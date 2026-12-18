// Violet for iPhone — Offline Violet: works with NO computer connected.
//
// Brain: Apple's on-device model (FoundationModels, iOS 26+, Apple Intelligence on).
//        Free, private, no internet needed. Without it, "basic mode" still
//        understands simple commands (timers, reminders, notes).
// Can do: timers and reminders (real iPhone notifications), notes, reading
//         replies aloud, and saving anything that needs the computer: it's sent
//         to your computer automatically the next time you connect.
import UIKit
import UserNotifications
import AVFoundation
#if canImport(FoundationModels)
import FoundationModels
#endif

// MARK: - Saved on the phone

struct OfflineMessage: Codable { var role: String; var text: String; var at: Date }
struct OfflineTimer: Codable { var id: String; var label: String; var endsAt: Date }

enum OfflineStore {
    private static let d = UserDefaults.standard
    private static func load<T: Decodable>(_ key: String, _ fallback: T) -> T {
        guard let data = d.data(forKey: key), let v = try? JSONDecoder().decode(T.self, from: data) else { return fallback }
        return v
    }
    private static func save<T: Encodable>(_ key: String, _ v: T) { if let data = try? JSONEncoder().encode(v) { d.set(data, forKey: key) } }

    static var messages: [OfflineMessage] { get { load("offline.messages", []) } set { save("offline.messages", Array(newValue.suffix(200))) } }
    static var notes: [OfflineMessage] { get { load("offline.notes", []) } set { save("offline.notes", Array(newValue.suffix(300))) } }
    /// Things to send to the computer when it's back
    static var queue: [String] { get { load("offline.queue", []) } set { save("offline.queue", Array(newValue.suffix(50))) } }
    static var timers: [OfflineTimer] {
        get { load("offline.timers", [OfflineTimer]()).filter { $0.endsAt > Date() } }
        set { save("offline.timers", newValue) }
    }
    /// Reminders set offline (for syncing to the computer's memory)
    static var reminders: [OfflineMessage] { get { load("offline.reminders", []) } set { save("offline.reminders", Array(newValue.suffix(200))) } }
    /// When notes/reminders were last copied to a computer
    static var syncedAt: Date { get { d.object(forKey: "offline.syncedAt") as? Date ?? .distantPast } set { d.set(newValue, forKey: "offline.syncedAt") } }
    /// Notes and reminders not copied to a computer yet
    static var unsynced: [[String: String]] {
        let since = syncedAt
        return notes.filter { $0.at > since }.map { ["kind": "note", "text": $0.text] }
            + reminders.filter { $0.at > since }.map { ["kind": "reminder", "text": $0.text] }
    }
    static var speak: Bool { get { d.object(forKey: "offline.speak") as? Bool ?? false } set { d.set(newValue, forKey: "offline.speak") } }
}

// MARK: - The brain

enum OfflineBrain {
    /// (works, what to show)
    static var status: (ok: Bool, label: String, why: String) {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            switch SystemLanguageModel.default.availability {
            case .available: return (true, "On-device AI", "Apple's on-device model, private and free.")
            case .unavailable(let reason):
                switch reason {
                case .deviceNotEligible: return (false, "Basic mode", "This iPhone can't run Apple's on-device AI.")
                case .appleIntelligenceNotEnabled: return (false, "Basic mode", "Turn on Apple Intelligence in iPhone Settings to chat offline.")
                case .modelNotReady: return (false, "Basic mode", "Apple's on-device AI is still downloading. Try again later.")
                @unknown default: return (false, "Basic mode", "Apple's on-device AI isn't available right now.")
                }
            }
        }
        #endif
        return (false, "Basic mode", "Offline chat needs iOS 26 with Apple Intelligence.")
    }

    private static var sessionBox: AnyObject?

    static func reset() { sessionBox = nil }

    static func instructions() -> String {
        let f = DateFormatter(); f.dateFormat = "EEEE, MMMM d, yyyy 'at' h:mm a"
        let notes = OfflineStore.notes.suffix(15).map { "- " + $0.text }.joined(separator: "\n")
        return """
        You are Violet, the user's personal assistant, running on their iPhone WITHOUT their computer (offline mode).
        Be friendly and brief: 1 to 4 short sentences.
        It is now \(f.string(from: Date())).
        You can do things by putting ONE tag on its own line at the very end of your reply:
        <timer seconds="600" label="Pizza"/>            a countdown timer
        <remind in="3600" text="Call mom"/>             a reminder in N seconds
        <remind at="2026-12-18T18:30" text="Gym"/>     a reminder at a local date and time
        <note text="Garage code is in the blue folder"/>  save a note
        <later text="what to do on the computer"/>      anything that needs their computer (files, apps, the screen,
                                                         web searches, smart home, their other devices). Say you'll do it when the computer is back.
        Never pretend you did something on the computer or looked something up online.
        Their saved notes:
        \(notes.isEmpty ? "(none)" : notes)
        """
    }

    /// Ask the on-device model. Falls back to basic mode when it isn't there.
    static func reply(to text: String, done: @escaping (String) -> Void) {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *), case .available = SystemLanguageModel.default.availability {
            let session: LanguageModelSession
            if let s = sessionBox as? LanguageModelSession { session = s }
            else { session = LanguageModelSession(instructions: instructions()); sessionBox = session }
            Task {
                do {
                    let r = try await session.respond(to: text)
                    await MainActor.run { done(r.content) }
                } catch {
                    // Context full or a refusal: start fresh once, then give up politely
                    sessionBox = nil
                    let again = LanguageModelSession(instructions: instructions())
                    sessionBox = again
                    if let r = try? await again.respond(to: text) { await MainActor.run { done(r.content) } }
                    else { await MainActor.run { done(basic(text) ?? "I couldn't answer that offline. I saved it for your computer.\n<later text=\"\(text.replacingOccurrences(of: "\"", with: "'"))\"/>") } }
                }
            }
            return
        }
        #endif
        done(basic(text) ?? "Without Apple's on-device AI I can only do timers, reminders and notes. I saved this for your computer and will send it when you connect.\n<later text=\"\(text.replacingOccurrences(of: "\"", with: "'"))\"/>")
    }

    /// Basic mode: simple commands, no AI. Returns nil when it doesn't understand.
    static func basic(_ raw: String) -> String? {
        let t = raw.lowercased()
        func amount(_ s: String) -> TimeInterval? {
            guard let m = s.range(of: #"(\d+(\.\d+)?)\s*(seconds?|secs?|s\b|minutes?|mins?|m\b|hours?|hrs?|h\b)"#, options: .regularExpression) else { return nil }
            let part = String(s[m])
            let n = Double(part.components(separatedBy: CharacterSet(charactersIn: "0123456789.").inverted).joined()) ?? 0
            if part.contains("h") { return n * 3600 }
            if part.contains("m") { return n * 60 }
            return n
        }
        if t.contains("timer"), let secs = amount(t) {
            return "Timer set.\n<timer seconds=\"\(Int(secs))\" label=\"Timer\"/>"
        }
        if t.hasPrefix("remind me") {
            let what = raw.range(of: #"\bto\b\s+(.+)$"#, options: .regularExpression).map { String(raw[$0]).dropFirst(3).trimmingCharacters(in: .whitespaces) } ?? "Reminder"
            if t.contains(" in "), let secs = amount(t) { return "Okay, I'll remind you.\n<remind in=\"\(Int(secs))\" text=\"\(what)\"/>" }
            if let m = t.range(of: #"at (\d{1,2})(:(\d{2}))?\s*(am|pm)?"#, options: .regularExpression) {
                let s = String(t[m]).replacingOccurrences(of: "at ", with: "")
                let digits = s.components(separatedBy: CharacterSet.decimalDigits.inverted).filter { !$0.isEmpty }.compactMap { Int($0) }
                var h = digits.first ?? 9; let min = digits.count > 1 ? digits[1] : 0
                if s.contains("pm"), h < 12 { h += 12 }; if s.contains("am"), h == 12 { h = 0 }
                var c = Calendar.current.dateComponents([.year, .month, .day], from: Date()); c.hour = h; c.minute = min
                var when = Calendar.current.date(from: c) ?? Date()
                if when < Date() { when = when.addingTimeInterval(86400) }
                let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd'T'HH:mm"
                return "Okay, I'll remind you.\n<remind at=\"\(f.string(from: when))\" text=\"\(what)\"/>"
            }
        }
        for p in ["note ", "note:", "remember that ", "remember "] where t.hasPrefix(p) {
            return "Saved to your notes.\n<note text=\"\(raw.dropFirst(p.count).trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "\"", with: "'"))\"/>"
        }
        if t.contains("my notes") || t == "notes" {
            let n = OfflineStore.notes.suffix(10).map { "• " + $0.text }.joined(separator: "\n")
            return n.isEmpty ? "You don't have any notes yet." : "Your notes:\n" + n
        }
        return nil
    }
}

// MARK: - Doing things

final class OfflineTools: NSObject, UNUserNotificationCenterDelegate {
    static let shared = OfflineTools()

    /// Runs the tags in a reply. Returns (text to show, lines describing what happened).
    func run(_ reply: String) -> (String, [String]) {
        var done: [String] = []
        let pattern = #"<(timer|remind|note|later)\b([^>]*?)/?>(?:\s*</\1>)?"#
        guard let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return (reply, []) }
        let ns = reply as NSString
        for m in re.matches(in: reply, range: NSRange(location: 0, length: ns.length)) {
            let kind = ns.substring(with: m.range(at: 1)).lowercased()
            let attrs = attributes(ns.substring(with: m.range(at: 2)))
            switch kind {
            case "timer":
                let secs = max(1, Double(attrs["seconds"] ?? "") ?? 60)
                let label = attrs["label"] ?? "Timer"
                schedule(id: "timer-\(UUID().uuidString)", title: "⏱ \(label)", body: "Time's up!", after: secs)
                var t = OfflineStore.timers; t.append(OfflineTimer(id: UUID().uuidString, label: label, endsAt: Date().addingTimeInterval(secs))); OfflineStore.timers = t
                done.append("⏱ Timer: \(label), \(duration(secs))")
                WidgetSync.update()
            case "remind":
                let text = attrs["text"] ?? "Reminder"
                var when: Date?
                if let s = attrs["in"], let n = Double(s) { when = Date().addingTimeInterval(max(1, n)) }
                if let a = attrs["at"] {
                    let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd'T'HH:mm"
                    when = f.date(from: String(a.prefix(16)))
                }
                if let w = when, w > Date() {
                    schedule(id: "remind-\(UUID().uuidString)", title: "🔔 Violet", body: text, after: w.timeIntervalSinceNow)
                    let f = DateFormatter(); f.dateStyle = Calendar.current.isDateInToday(w) ? .none : .medium; f.timeStyle = .short
                    done.append("🔔 Reminder \(f.string(from: w)): \(text)")
                    var r = OfflineStore.reminders; r.append(OfflineMessage(role: "reminder", text: "\(text) (\(f.string(from: w)))", at: Date())); OfflineStore.reminders = r
                } else { done.append("⚠️ Couldn't set that reminder (the time didn't make sense).") }
            case "note":
                if let text = attrs["text"], !text.isEmpty {
                    var n = OfflineStore.notes; n.append(OfflineMessage(role: "note", text: text, at: Date())); OfflineStore.notes = n
                    done.append("📝 Saved to notes")
                }
            case "later":
                if let text = attrs["text"], !text.isEmpty {
                    var q = OfflineStore.queue; q.append(text); OfflineStore.queue = q
                    done.append("💻 Saved for your computer (\(q.count) waiting)")
                }
            default: break
            }
        }
        let clean = re.stringByReplacingMatches(in: reply, range: NSRange(location: 0, length: ns.length), withTemplate: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return (clean, done)
    }

    private func attributes(_ s: String) -> [String: String] {
        var out: [String: String] = [:]
        guard let re = try? NSRegularExpression(pattern: #"(\w+)\s*=\s*"([^"]*)""#) else { return out }
        let ns = s as NSString
        for m in re.matches(in: s, range: NSRange(location: 0, length: ns.length)) {
            out[ns.substring(with: m.range(at: 1)).lowercased()] = ns.substring(with: m.range(at: 2))
        }
        return out
    }

    private func duration(_ s: Double) -> String {
        if s < 90 { return "\(Int(s)) seconds" }
        if s < 5400 { return "\(Int((s / 60).rounded())) minutes" }
        return String(format: "%.1f hours", s / 3600)
    }

    private func schedule(id: String, title: String, body: String, after: TimeInterval) {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.requestAuthorization(options: [.alert, .sound, .badge]) { ok, _ in
            guard ok else { return }
            let c = UNMutableNotificationContent()
            c.title = title; c.body = body; c.sound = .default
            center.add(UNNotificationRequest(identifier: id, content: c, trigger: UNTimeIntervalNotificationTrigger(timeInterval: max(1, after), repeats: false)))
        }
    }

    // Show the alert even while Violet is open
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .list])
    }
}

// MARK: - "Not connected" bar

final class NotConnectedBar: UIView {
    var onOffline: (() -> Void)?
    var onRetry: (() -> Void)?
    private let label = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = UIColor(red: 0.42, green: 0.12, blue: 0.18, alpha: 0.96)
        layer.cornerRadius = 16
        layer.shadowColor = UIColor.black.cgColor; layer.shadowOpacity = 0.35; layer.shadowRadius = 14; layer.shadowOffset = CGSize(width: 0, height: 6)
        let dot = UIView(); dot.backgroundColor = UIColor(red: 1, green: 0.45, blue: 0.45, alpha: 1); dot.layer.cornerRadius = 4
        label.text = "Not connected to a computer"
        label.font = .systemFont(ofSize: 14, weight: .semibold)
        label.textColor = .white
        label.adjustsFontSizeToFitWidth = true; label.minimumScaleFactor = 0.8
        func pill(_ t: String, _ sel: Selector, strong: Bool) -> UIButton {
            var c = UIButton.Configuration.filled()
            c.title = t; c.cornerStyle = .capsule
            c.baseBackgroundColor = strong ? .white : UIColor.white.withAlphaComponent(0.16)
            c.baseForegroundColor = strong ? UIColor(red: 0.3, green: 0.06, blue: 0.12, alpha: 1) : .white
            c.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 11, bottom: 6, trailing: 11)
            c.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { var a = $0; a.font = .systemFont(ofSize: 13, weight: .semibold); return a }
            let b = UIButton(configuration: c); b.addTarget(self, action: sel, for: .touchUpInside); return b
        }
        let row = UIStackView(arrangedSubviews: [dot, label, UIView(), pill("Retry", #selector(retry), strong: false), pill("Offline", #selector(offline), strong: true)])
        row.alignment = .center; row.spacing = 8
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        NSLayoutConstraint.activate([
            dot.widthAnchor.constraint(equalToConstant: 8), dot.heightAnchor.constraint(equalToConstant: 8),
            row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 14), row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            row.topAnchor.constraint(equalTo: topAnchor, constant: 8), row.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8)
        ])
        isAccessibilityElement = false
    }
    required init?(coder: NSCoder) { fatalError() }
    func set(_ text: String) { label.text = text }
    @objc private func retry() { UIImpactFeedbackGenerator(style: .light).impactOccurred(); onRetry?() }
    @objc private func offline() { UIImpactFeedbackGenerator(style: .medium).impactOccurred(); onOffline?() }
}

// MARK: - Offline chat screen

final class OfflineView: UIView, UITextFieldDelegate {
    var onClose: (() -> Void)?          // back to your computers / the connected app
    var onComputers: (() -> Void)?
    var onSettings: (() -> Void)?
    private let gearButton = UIButton(type: .system)
    var computerBack = false { didSet { refreshHeader() } }

    private let statusLabel = UILabel()
    private let subLabel = UILabel()
    private let backButton = UIButton(type: .system)
    private let scroll = UIScrollView()
    private let stack = UIStackView()
    private let field = UITextField()
    private let sendButton = UIButton(type: .system)
    private let speakButton = UIButton(type: .system)
    private let timerLabel = UILabel()
    private let chips = UIStackView()
    private var busy = false
    private var tick: Timer?
    private let voice = AVSpeechSynthesizer()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = Theme.background
        overrideUserInterfaceStyle = .dark

        // Header
        let title = UILabel()
        title.text = "Offline Violet"
        title.font = .systemFont(ofSize: 22, weight: .bold); title.textColor = Theme.text
        statusLabel.font = .systemFont(ofSize: 12, weight: .semibold); statusLabel.textColor = Theme.accent
        subLabel.font = .systemFont(ofSize: 13); subLabel.textColor = Theme.muted; subLabel.numberOfLines = 2
        backButton.setTitle("Computers", for: .normal); backButton.tintColor = Theme.accent
        backButton.titleLabel?.font = .systemFont(ofSize: 16, weight: .semibold)
        backButton.addTarget(self, action: #selector(tapBack), for: .touchUpInside)
        speakButton.tintColor = Theme.accent
        speakButton.addTarget(self, action: #selector(tapSpeak), for: .touchUpInside)
        let titles = UIStackView(arrangedSubviews: [title, statusLabel]); titles.axis = .vertical; titles.spacing = 2
        gearButton.setImage(UIImage(systemName: "gearshape.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 18, weight: .semibold)), for: .normal)
        gearButton.tintColor = Theme.accent
        gearButton.accessibilityLabel = "Settings"
        gearButton.addTarget(self, action: #selector(tapGear), for: .touchUpInside)
        let head = UIStackView(arrangedSubviews: [titles, UIView(), speakButton, gearButton, backButton]); head.alignment = .center; head.spacing = 14
        timerLabel.font = .monospacedDigitSystemFont(ofSize: 14, weight: .semibold); timerLabel.textColor = Theme.text
        timerLabel.isHidden = true

        // Messages
        stack.axis = .vertical; stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(stack)
        scroll.keyboardDismissMode = .interactive
        scroll.alwaysBounceVertical = true

        // Quick actions
        chips.spacing = 8
        for (t, prompt) in [("10 min timer", "Set a 10 minute timer"), ("Remind me in 1 hour", "Remind me in 1 hour to check on this"), ("My notes", "my notes"), ("For my computer", "")] {
            var c = UIButton.Configuration.gray(); c.title = t; c.cornerStyle = .capsule
            c.baseBackgroundColor = Theme.surface; c.baseForegroundColor = Theme.text
            c.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { var a = $0; a.font = .systemFont(ofSize: 13, weight: .medium); return a }
            let b = UIButton(configuration: c, primaryAction: UIAction { [weak self] _ in
                if prompt.isEmpty { self?.showQueue() } else { self?.send(prompt) }
            })
            chips.addArrangedSubview(b)
        }
        let chipScroll = UIScrollView(); chipScroll.showsHorizontalScrollIndicator = false
        chips.translatesAutoresizingMaskIntoConstraints = false; chipScroll.addSubview(chips)

        // Input
        field.placeholder = "Ask Violet offline…"
        field.textColor = Theme.text
        field.backgroundColor = Theme.surface
        field.layer.cornerRadius = 20
        field.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 14, height: 1)); field.leftViewMode = .always
        field.returnKeyType = .send; field.delegate = self
        field.attributedPlaceholder = NSAttributedString(string: "Ask Violet offline…", attributes: [.foregroundColor: Theme.muted])
        sendButton.setImage(UIImage(systemName: "arrow.up.circle.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 32)), for: .normal)
        sendButton.tintColor = Theme.accent
        sendButton.addTarget(self, action: #selector(tapSend), for: .touchUpInside)
        let input = UIStackView(arrangedSubviews: [field, sendButton]); input.spacing = 8; input.alignment = .center

        for v in [head, subLabel, timerLabel, scroll, chipScroll, input] as [UIView] { v.translatesAutoresizingMaskIntoConstraints = false; addSubview(v) }
        let g = safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            head.topAnchor.constraint(equalTo: g.topAnchor, constant: 12),
            head.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 18), head.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -18),
            subLabel.topAnchor.constraint(equalTo: head.bottomAnchor, constant: 6),
            subLabel.leadingAnchor.constraint(equalTo: head.leadingAnchor), subLabel.trailingAnchor.constraint(equalTo: head.trailingAnchor),
            timerLabel.topAnchor.constraint(equalTo: subLabel.bottomAnchor, constant: 6), timerLabel.leadingAnchor.constraint(equalTo: head.leadingAnchor),
            scroll.topAnchor.constraint(equalTo: timerLabel.bottomAnchor, constant: 8),
            scroll.leadingAnchor.constraint(equalTo: leadingAnchor), scroll.trailingAnchor.constraint(equalTo: trailingAnchor),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 8),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -8),
            stack.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor, constant: -16),
            chipScroll.topAnchor.constraint(equalTo: scroll.bottomAnchor, constant: 6),
            chipScroll.leadingAnchor.constraint(equalTo: leadingAnchor), chipScroll.trailingAnchor.constraint(equalTo: trailingAnchor),
            chipScroll.heightAnchor.constraint(equalToConstant: 36),
            chips.leadingAnchor.constraint(equalTo: chipScroll.contentLayoutGuide.leadingAnchor, constant: 16),
            chips.trailingAnchor.constraint(equalTo: chipScroll.contentLayoutGuide.trailingAnchor, constant: -16),
            chips.topAnchor.constraint(equalTo: chipScroll.contentLayoutGuide.topAnchor),
            chips.heightAnchor.constraint(equalTo: chipScroll.frameLayoutGuide.heightAnchor),
            input.topAnchor.constraint(equalTo: chipScroll.bottomAnchor, constant: 8),
            input.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 14), input.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -10),
            input.bottomAnchor.constraint(equalTo: keyboardLayoutGuide.topAnchor, constant: -8),
            field.heightAnchor.constraint(equalToConstant: 42)
        ])
        refreshHeader()
        reloadMessages()
    }
    required init?(coder: NSCoder) { fatalError() }

    // MARK: Showing

    func start() {
        refreshHeader()
        reloadMessages()
        tick?.invalidate()
        tick = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.updateTimers() }
        updateTimers()
    }
    func stop() { tick?.invalidate(); tick = nil; voice.stopSpeaking(at: .immediate); endEditing(true) }

    func refresh() { refreshHeader(); reloadMessages(); updateTimers() }

    func clearChat() { OfflineStore.messages = []; OfflineBrain.reset(); reloadMessages() }

    private func refreshHeader() {
        let s = OfflineBrain.status
        statusLabel.text = "● NOT CONNECTED · \(s.label.uppercased())"
        statusLabel.textColor = s.ok ? Theme.accent : UIColor.systemOrange
        let q = OfflineStore.queue.count
        subLabel.text = computerBack ? "Your computer is back. Tap Computers to switch\(q > 0 ? " and send the \(q) saved item\(q == 1 ? "" : "s")" : "")."
            : s.why + (q > 0 ? " \(q) saved for your computer." : "")
        subLabel.textColor = computerBack ? UIColor.systemGreen : Theme.muted
        speakButton.setImage(UIImage(systemName: OfflineStore.speak ? "speaker.wave.2.fill" : "speaker.slash"), for: .normal)
        speakButton.accessibilityLabel = OfflineStore.speak ? "Stop reading replies aloud" : "Read replies aloud"
    }

    private func updateTimers() {
        let t = OfflineStore.timers.sorted { $0.endsAt < $1.endsAt }
        guard let first = t.first else { timerLabel.isHidden = true; return }
        let left = max(0, Int(first.endsAt.timeIntervalSinceNow))
        timerLabel.text = "⏱ \(first.label)  \(String(format: "%d:%02d", left / 60, left % 60))" + (t.count > 1 ? "  (+\(t.count - 1) more)" : "")
        timerLabel.isHidden = false
    }

    // MARK: Messages

    private func reloadMessages() {
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        let msgs = OfflineStore.messages
        if msgs.isEmpty {
            addBubble(role: "assistant", text: "Hi! You're not connected to a computer, but I can still help: chat, timers, reminders and notes. Anything that needs your computer, I'll save and send when you're connected again.", save: false)
        } else { msgs.suffix(60).forEach { addBubble(role: $0.role, text: $0.text, save: false) } }
        scrollToEnd()
    }

    @discardableResult
    private func addBubble(role: String, text: String, save: Bool = true, extra: [String] = []) -> UILabel {
        let label = UILabel()
        label.numberOfLines = 0
        label.font = .systemFont(ofSize: 16)
        label.textColor = role == "user" ? UIColor(red: 0.07, green: 0.03, blue: 0.12, alpha: 1) : Theme.text
        label.text = text + (extra.isEmpty ? "" : "\n\n" + extra.joined(separator: "\n"))
        let bubble = UIView()
        bubble.backgroundColor = role == "user" ? Theme.accent : Theme.surface
        bubble.layer.cornerRadius = 16
        label.translatesAutoresizingMaskIntoConstraints = false
        bubble.addSubview(label)
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: bubble.leadingAnchor, constant: 12), label.trailingAnchor.constraint(equalTo: bubble.trailingAnchor, constant: -12),
            label.topAnchor.constraint(equalTo: bubble.topAnchor, constant: 9), label.bottomAnchor.constraint(equalTo: bubble.bottomAnchor, constant: -9)
        ])
        let row = UIStackView(arrangedSubviews: role == "user" ? [UIView(), bubble] : [bubble, UIView()])
        row.alignment = .top
        bubble.widthAnchor.constraint(lessThanOrEqualTo: row.widthAnchor, multiplier: 0.82).isActive = true
        stack.addArrangedSubview(row)
        if save {
            var m = OfflineStore.messages
            m.append(OfflineMessage(role: role, text: label.text ?? text, at: Date()))
            OfflineStore.messages = m
        }
        return label
    }

    private func scrollToEnd() {
        layoutIfNeeded()
        let y = max(0, scroll.contentSize.height - scroll.bounds.height + scroll.contentInset.bottom)
        scroll.setContentOffset(CGPoint(x: 0, y: y), animated: true)
    }

    // MARK: Sending

    func textFieldShouldReturn(_ textField: UITextField) -> Bool { tapSend(); return false }
    @objc private func tapSend() { send(field.text ?? "") }

    private func send(_ raw: String) {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !busy else { return }
        field.text = ""
        busy = true; sendButton.isEnabled = false
        addBubble(role: "user", text: text)
        let thinking = addBubble(role: "assistant", text: "…", save: false)
        scrollToEnd()
        OfflineBrain.reply(to: text) { [weak self] reply in
            guard let self else { return }
            let (clean, did) = OfflineTools.shared.run(reply)
            thinking.superview?.superview?.removeFromSuperview()
            self.addBubble(role: "assistant", text: clean.isEmpty ? "Done." : clean, extra: did)
            self.busy = false; self.sendButton.isEnabled = true
            self.refreshHeader(); self.updateTimers(); self.scrollToEnd()
            if OfflineStore.speak, !clean.isEmpty {
                let u = AVSpeechUtterance(string: clean)
                u.rate = AVSpeechUtteranceDefaultSpeechRate * 1.03
                self.voice.speak(u)
            }
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
    }

    // MARK: Buttons

    @objc private func tapBack() { stop(); onComputers?() }
    @objc private func tapGear() { endEditing(true); onSettings?() }
    @objc private func tapSpeak() { OfflineStore.speak.toggle(); if !OfflineStore.speak { voice.stopSpeaking(at: .immediate) }; refreshHeader() }

    func showNotes() {
        let n = OfflineStore.notes
        let a = UIAlertController(title: "Notes (\(n.count))", message: n.isEmpty ? "No notes yet. Say \"note: …\" or \"remember …\"." : n.suffix(25).map { "• " + $0.text }.joined(separator: "\n"), preferredStyle: .alert)
        if !n.isEmpty { a.addAction(UIAlertAction(title: "Delete all notes", style: .destructive) { [weak self] _ in OfflineStore.notes = []; OfflineBrain.reset(); self?.refreshHeader() }) }
        a.addAction(UIAlertAction(title: "OK", style: .default))
        window?.rootViewController?.present(a, animated: true)
    }

    func showQueue() {
        let q = OfflineStore.queue
        let a = UIAlertController(title: "Saved for your computer", message: q.isEmpty ? "Nothing yet. Ask for something that needs your computer and I'll save it here." : q.enumerated().map { "\($0.offset + 1). \($0.element)" }.joined(separator: "\n"), preferredStyle: .alert)
        if !q.isEmpty { a.addAction(UIAlertAction(title: "Clear all", style: .destructive) { [weak self] _ in OfflineStore.queue = []; self?.refreshHeader() }) }
        a.addAction(UIAlertAction(title: "OK", style: .default))
        window?.rootViewController?.present(a, animated: true)
    }
}
