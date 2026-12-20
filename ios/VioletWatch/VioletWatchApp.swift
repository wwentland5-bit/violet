// Violet for Apple Watch.
// Tap the mic, say what you want, and Violet answers on your wrist (and out loud
// if you like). Questions go through Violet on your iPhone to your computer;
// with no computer around, your iPhone's on-device AI answers.
import SwiftUI
import WatchConnectivity
import AVFoundation
import WatchKit

@main
struct VioletWatchApp: App {
    @StateObject private var model = WatchModel()
    var body: some Scene {
        WindowGroup { ContentView().environmentObject(model) }
    }
}

struct Exchange: Identifiable, Codable {
    var id = UUID()
    var question: String
    var answer: String
    var note: String = ""
}

final class WatchModel: NSObject, ObservableObject, WCSessionDelegate {
    @Published var history: [Exchange] = []
    @Published var waiting = false
    @Published var status = "Connecting…"
    @Published var progress: (active: Bool, percent: Int, label: String) = (false, 0, "")
    @AppStorage("speak") var speak = true
    private let voice = AVSpeechSynthesizer()
    private var poll: Timer?

    override init() {
        super.init()
        if let d = UserDefaults.standard.data(forKey: "history"), let h = try? JSONDecoder().decode([Exchange].self, from: d) { history = h }
        if WCSession.isSupported() { WCSession.default.delegate = self; WCSession.default.activate() }
    }

    func refreshStatus() {
        guard WCSession.default.activationState == .activated else { status = "Open Violet on your iPhone"; return }
        guard WCSession.default.isReachable else { status = "iPhone not nearby"; return }
        WCSession.default.sendMessage(["status": true], replyHandler: { r in
            DispatchQueue.main.async {
                let name = r["computer"] as? String ?? ""
                let paired = r["paired"] as? Bool ?? false
                self.status = !paired ? "Open Violet on iPhone once" : name.isEmpty ? "Ready" : "Ready · \(name)"
            }
        }, errorHandler: { _ in DispatchQueue.main.async { self.status = "Open Violet on your iPhone" } })
    }

    func ask(_ text: String) {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, !waiting else { return }
        waiting = true
        history.insert(Exchange(question: q, answer: "…"), at: 0)
        WKInterfaceDevice.current().play(.start)
        let s = WCSession.default
        if s.isReachable {
            s.sendMessage(["ask": q], replyHandler: { _ in }, errorHandler: { _ in s.transferUserInfo(["ask": q]) })
        } else {
            s.transferUserInfo(["ask": q])   // delivered when the iPhone is back in range
            history[0].answer = "Sent. Your iPhone will answer when it's nearby."
        }
        startPolling()
    }

    /// Ask the iPhone what Violet is doing, every few seconds while waiting
    private func startPolling() {
        poll?.invalidate()
        poll = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
            guard let self, self.waiting, WCSession.default.isReachable else { return }
            WCSession.default.sendMessage(["progress": true], replyHandler: { r in
                DispatchQueue.main.async {
                    self.progress = (r["active"] as? Bool ?? false, r["percent"] as? Int ?? 0, r["label"] as? String ?? "")
                }
            }, errorHandler: nil)
        }
    }

    private func receive(_ info: [String: Any]) {
        guard let answer = info["answer"] as? String else { return }
        DispatchQueue.main.async {
            if let i = self.history.firstIndex(where: { $0.answer == "…" || $0.answer.hasPrefix("Sent.") }) {
                self.history[i].answer = answer
                self.history[i].note = info["note"] as? String ?? ""
            } else {
                self.history.insert(Exchange(question: "", answer: answer, note: info["note"] as? String ?? ""), at: 0)
            }
            self.history = Array(self.history.prefix(12))
            if let d = try? JSONEncoder().encode(self.history) { UserDefaults.standard.set(d, forKey: "history") }
            self.waiting = false
            self.progress = (false, 0, "")
            self.poll?.invalidate()
            WKInterfaceDevice.current().play((info["error"] as? Bool ?? false) ? .failure : .success)
            if self.speak && !(info["error"] as? Bool ?? false) {
                let u = AVSpeechUtterance(string: String(answer.prefix(600)))
                u.rate = AVSpeechUtteranceDefaultSpeechRate
                self.voice.speak(u)
            }
        }
    }
    func stopSpeaking() { voice.stopSpeaking(at: .immediate) }

    // MARK: WCSessionDelegate
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        DispatchQueue.main.async { self.refreshStatus() }
    }
    func sessionReachabilityDidChange(_ session: WCSession) { DispatchQueue.main.async { self.refreshStatus() } }
    func session(_ session: WCSession, didReceiveMessage message: [String: Any]) { receive(message) }
    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) { receive(userInfo) }
}

struct ContentView: View {
    @EnvironmentObject var model: WatchModel
    private let quick = ["What's on my schedule today?", "What's the weather?", "Remind me in 1 hour to check the oven", "What is Violet working on?"]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 10) {
                    Text(model.status).font(.caption2).foregroundStyle(.secondary)

                    // The big button: dictation (or Scribble / keyboard)
                    TextFieldLink(prompt: Text("Ask Violet")) {
                        ZStack {
                            Circle().fill(LinearGradient(colors: [Color(red: 0.70, green: 0.53, blue: 1), Color(red: 0.42, green: 0.28, blue: 0.95)], startPoint: .topLeading, endPoint: .bottomTrailing))
                            if model.waiting {
                                if model.progress.active {
                                    Circle().trim(from: 0, to: CGFloat(max(3, model.progress.percent)) / 100)
                                        .stroke(.white, style: StrokeStyle(lineWidth: 5, lineCap: .round)).rotationEffect(.degrees(-90)).padding(5)
                                    Text("\(model.progress.percent)%").font(.title3.bold()).foregroundStyle(.white)
                                } else {
                                    ProgressView().tint(.white)
                                }
                            } else {
                                Image(systemName: "mic.fill").font(.system(size: 30, weight: .bold)).foregroundStyle(.white)
                            }
                        }
                        .frame(width: 88, height: 88)
                    } onSubmit: { text in model.ask(text) }
                    .buttonStyle(.plain)
                    .disabled(model.waiting)
                    .accessibilityLabel(model.waiting ? "Violet is working" : "Ask Violet")

                    if model.waiting, !model.progress.label.isEmpty {
                        Text(model.progress.label).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                    }

                    if let last = model.history.first {
                        VStack(alignment: .leading, spacing: 4) {
                            if !last.question.isEmpty { Text(last.question).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
                            Text(last.answer).font(.body)
                            if !last.note.isEmpty { Text(last.note).font(.caption2).foregroundStyle(.orange) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(8)
                        .background(RoundedRectangle(cornerRadius: 12).fill(Color.white.opacity(0.08)))
                        .onTapGesture { model.stopSpeaking() }
                    }

                    // One-tap questions
                    ForEach(quick, id: \.self) { q in
                        Button(q) { model.ask(q) }.font(.caption).disabled(model.waiting)
                    }

                    if model.history.count > 1 {
                        NavigationLink("Earlier") { HistoryView() }.font(.caption)
                    }
                    Toggle("Read answers aloud", isOn: $model.speak).font(.caption)
                }
                .padding(.horizontal, 4)
            }
            .navigationTitle("Violet")
            .onAppear { model.refreshStatus() }
        }
    }
}

struct HistoryView: View {
    @EnvironmentObject var model: WatchModel
    var body: some View {
        List(model.history.dropFirst()) { e in
            VStack(alignment: .leading, spacing: 3) {
                if !e.question.isEmpty { Text(e.question).font(.caption).foregroundStyle(.secondary) }
                Text(e.answer).font(.footnote)
            }
        }
        .navigationTitle("Earlier")
    }
}
