// Violet widgets: Home Screen (small, medium) and Lock Screen.
// Shows what Violet is working on (a progress ring/bar, with or without words),
// how many of your computers are online, your running timer, and a
// tap-to-talk button. Progress comes straight from your computers (over
// Tailscale, your own devices only), so it updates even with the app closed. The app shares its computer list and timer through the
// App Group "group.com.wentland.violet". If your signer drops the App Group,
// the widget still works as a Talk / Offline button.
import WidgetKit
import SwiftUI

private let group = "group.com.wentland.violet"
private let accent = Color(red: 0.70, green: 0.53, blue: 1.0)

struct ComputerInfo: Codable { var name: String; var url: String; var os: String }
struct TimerInfo: Codable { var label: String; var endsAt: Date }

/// What Violet is doing: from the computer (/api/progress) or what the app last shared
struct TaskInfo {
    var active: Bool
    var title: String
    var label: String
    var percent: Int
    var step: Int
    var of: Int
    var ok: Bool
    var finishedAt: Date?
    var computer: String
    static func from(_ j: [String: Any], computer: String) -> TaskInfo? {
        if (j["active"] as? Bool) == true {
            return TaskInfo(active: true, title: j["title"] as? String ?? "", label: j["label"] as? String ?? "Working…",
                            percent: j["percent"] as? Int ?? 0, step: j["step"] as? Int ?? 0, of: j["of"] as? Int ?? 0,
                            ok: true, finishedAt: nil, computer: computer)
        }
        if let l = j["last"] as? [String: Any], let ms = l["finishedAt"] as? Double {
            return TaskInfo(active: false, title: l["title"] as? String ?? "", label: "", percent: 100, step: 0, of: 0,
                            ok: l["ok"] as? Bool ?? true, finishedAt: Date(timeIntervalSince1970: ms / 1000), computer: computer)
        }
        return nil
    }
    /// Finished in the last 15 minutes: worth showing "Done"
    var recentlyDone: Bool { !active && (finishedAt.map { Date().timeIntervalSince($0) < 900 } ?? false) }
}

struct VioletEntry: TimelineEntry {
    let date: Date
    let computers: [(name: String, online: Bool)]
    let timer: TimerInfo?
    let shared: Bool          // false = no App Group data (signer dropped it)
    var task: TaskInfo? = nil
    var words: Bool = true    // Personalize → Task progress: "Bar only" hides the words
    var brief: String = ""    // morning brief line from the computer, like "58°F ☀️ · 2 reminders"
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> VioletEntry {
        VioletEntry(date: Date(), computers: [("Gaming PC", true), ("Server", true)], timer: TimerInfo(label: "Pizza", endsAt: Date().addingTimeInterval(540)), shared: true,
                    task: TaskInfo(active: true, title: "Compare RX 9070 prices", label: "Checking stores", percent: 60, step: 3, of: 5, ok: true, finishedAt: nil, computer: "Gaming PC"))
    }
    func getSnapshot(in context: Context, completion: @escaping (VioletEntry) -> Void) {
        context.isPreview ? completion(placeholder(in: context)) : load(completion)
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<VioletEntry>) -> Void) {
        load { e in
            var next = Date().addingTimeInterval(15 * 60)
            if let t = e.timer, t.endsAt > Date(), t.endsAt < next { next = t.endsAt.addingTimeInterval(1) }
            if e.task?.active == true { next = Date().addingTimeInterval(60) }          // working: check again in a minute
            else if e.task?.recentlyDone == true { next = min(next, Date().addingTimeInterval(5 * 60)) }
            completion(Timeline(entries: [e], policy: .after(next)))
        }
    }

    /// Read what the app shared, then ask each computer if it's online (4 s each, in parallel)
    private func load(_ done: @escaping (VioletEntry) -> Void) {
        let d = UserDefaults(suiteName: group)
        let list = (d?.data(forKey: "widget.computers")).flatMap { try? JSONDecoder().decode([ComputerInfo].self, from: $0) } ?? []
        var timer = (d?.data(forKey: "widget.timer")).flatMap { try? JSONDecoder().decode(TimerInfo.self, from: $0) }
        if let t = timer, t.endsAt <= Date() { timer = nil }
        let words = d?.object(forKey: "widget.words") as? Bool ?? true
        // What the app shared last (used when no computer answers)
        var appTask: TaskInfo? = nil
        if let data = d?.data(forKey: "widget.task"), let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let at = j["updated"] as? Double, Date().timeIntervalSince1970 - at < 600 {
            let active = j["active"] as? Bool ?? false
            appTask = TaskInfo(active: active, title: j["title"] as? String ?? "", label: j["label"] as? String ?? "",
                               percent: j["percent"] as? Int ?? 0, step: j["step"] as? Int ?? 0, of: j["of"] as? Int ?? 0,
                               ok: j["ok"] as? Bool ?? true, finishedAt: active ? nil : Date(timeIntervalSince1970: at), computer: "")
        }
        guard !list.isEmpty else { done(VioletEntry(date: Date(), computers: [], timer: timer, shared: d?.bool(forKey: "widget.ready") ?? false, task: appTask, words: words)); return }
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 4; cfg.timeoutIntervalForResource = 6
        let session = URLSession(configuration: cfg)
        var results = Array(repeating: false, count: list.count)
        var tasks = Array<TaskInfo?>(repeating: nil, count: list.count)
        var briefs = Array<String>(repeating: "", count: list.count)
        let lock = NSLock()
        let g = DispatchGroup()
        for (i, c) in list.prefix(4).enumerated() {
            guard let base = URL(string: c.url) else { continue }
            g.enter()
            session.dataTask(with: base.appendingPathComponent("manifest.webmanifest")) { _, resp, _ in
                lock.lock(); results[i] = (resp as? HTTPURLResponse)?.statusCode == 200; lock.unlock()
                g.leave()
            }.resume()
            // Is Violet working on something there? (Tailscale vouches that this phone is yours)
            g.enter()
            session.dataTask(with: base.appendingPathComponent("api/progress")) { data, resp, _ in
                if (resp as? HTTPURLResponse)?.statusCode == 200, let data,
                   let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    lock.lock(); tasks[i] = TaskInfo.from(j, computer: c.name); briefs[i] = j["brief"] as? String ?? ""; lock.unlock()
                }
                g.leave()
            }.resume()
        }
        g.notify(queue: .main) {
            let found = tasks.compactMap { $0 }
            let task = found.first(where: { $0.active })
                ?? (appTask?.active == true ? appTask : nil)
                ?? found.filter { $0.recentlyDone }.max(by: { ($0.finishedAt ?? .distantPast) < ($1.finishedAt ?? .distantPast) })
                ?? (appTask?.recentlyDone == true ? appTask : nil)
            done(VioletEntry(date: Date(), computers: list.prefix(4).enumerated().map { ($0.element.name, results[$0.offset]) }, timer: timer, shared: true, task: task, words: words,
                             brief: briefs.first(where: { !$0.isEmpty }) ?? ""))
        }
    }
}

struct VioletWidgetView: View {
    @Environment(\.widgetFamily) var family
    let entry: VioletEntry

    var onlineText: String {
        if entry.computers.isEmpty { return entry.shared ? "No computers yet" : "Tap to talk" }
        let on = entry.computers.filter(\.online).count
        return on == 0 ? "Not connected" : "\(on) of \(entry.computers.count) online"
    }

    var working: TaskInfo? { entry.task?.active == true ? entry.task : nil }
    var finished: TaskInfo? { entry.task?.recentlyDone == true ? entry.task : nil }
    var stepText: String { guard let t = working else { return "" }; return t.of > 0 ? "Step \(t.step) of \(t.of)" : "\(t.percent)%" }

    var body: some View {
        if let t = working { taskView(t) } else { normalView }
    }

    // ---------- While Violet is working ----------
    @ViewBuilder func taskView(_ t: TaskInfo) -> some View {
        let value = Double(t.percent) / 100
        switch family {
        case .accessoryCircular:
            Gauge(value: value) { Image(systemName: "sparkles") } currentValueLabel: { Text("\(t.percent)") }
                .gaugeStyle(.accessoryCircularCapacity)
                .widgetURL(URL(string: "violet://talk"))
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 3) {
                Text(entry.words ? t.title : "Violet is working").font(.headline).lineLimit(1)
                ProgressView(value: value)
                if entry.words { Text("\(t.label) · \(stepText)").font(.caption).lineLimit(1) }
            }.widgetURL(URL(string: "violet://talk"))
        case .systemMedium:
            HStack(spacing: 14) {
                ring(value, size: 64, label: "\(t.percent)%")
                VStack(alignment: .leading, spacing: 5) {
                    Text("Violet is working").font(.caption).foregroundStyle(.secondary)
                    if entry.words {
                        Text(t.title).font(.subheadline.weight(.semibold)).lineLimit(2)
                        Text(t.label).font(.caption).foregroundStyle(accent).lineLimit(1)
                    }
                    ProgressView(value: value).tint(accent)
                    Text(entry.words ? "\(stepText)\(t.computer.isEmpty ? "" : " · " + t.computer)" : stepText)
                        .font(.caption2.monospacedDigit()).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }.widgetURL(URL(string: "violet://talk"))
        default:
            VStack(alignment: .leading, spacing: 6) {
                ring(value, size: 54, label: "\(t.percent)%")
                Spacer(minLength: 0)
                if entry.words {
                    Text(t.title).font(.caption.weight(.semibold)).lineLimit(2)
                    Text(t.label).font(.caption2).foregroundStyle(accent).lineLimit(1)
                } else {
                    ProgressView(value: value).tint(accent)
                }
            }.widgetURL(URL(string: "violet://talk"))
        }
    }

    func ring(_ value: Double, size: CGFloat, label: String) -> some View {
        ZStack {
            Circle().stroke(accent.opacity(0.22), lineWidth: 6)
            Circle().trim(from: 0, to: max(0.03, value)).stroke(accent, style: StrokeStyle(lineWidth: 6, lineCap: .round)).rotationEffect(.degrees(-90))
            Text(label).font(.system(size: size * 0.24, weight: .bold).monospacedDigit())
        }.frame(width: size, height: size)
    }

    /// "Done ✓ Compare RX 9070 prices" for a few minutes after it finishes
    @ViewBuilder var doneLine: some View {
        if let f = finished {
            HStack(spacing: 4) {
                Image(systemName: f.ok ? "checkmark.circle.fill" : "exclamationmark.circle.fill").foregroundStyle(f.ok ? Color.green : Color.orange)
                Text(entry.words && !f.title.isEmpty ? f.title : (f.ok ? "Done" : "Stopped")).lineLimit(1)
            }.font(.caption2)
        }
    }

    // ---------- Normal: talk, computers, timer ----------
    @ViewBuilder var normalView: some View {
        switch family {
        case .accessoryCircular:
            ZStack { AccessoryWidgetBackground(); Image(systemName: "waveform").font(.title2) }
                .widgetURL(URL(string: "violet://talk"))
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 2) {
                Text("Violet").font(.headline)
                if finished != nil { doneLine } else { Text(entry.brief.isEmpty ? onlineText : entry.brief).font(.caption).lineLimit(1) }
                if let t = entry.timer { Text("⏱ \(t.label) ") + Text(t.endsAt, style: .timer) }
            }.widgetURL(URL(string: "violet://talk"))
        case .systemMedium:
            HStack(spacing: 14) {
                talkCircle
                VStack(alignment: .leading, spacing: 5) {
                    Text(onlineText).font(.subheadline.weight(.semibold))
                    if !entry.brief.isEmpty { Text(entry.brief).font(.caption).foregroundStyle(accent).lineLimit(1) }
                    ForEach(Array(entry.computers.prefix(3).enumerated()), id: \.offset) { _, c in
                        HStack(spacing: 6) {
                            Circle().fill(c.online ? Color.green : Color.red).frame(width: 7, height: 7)
                            Text(c.name).font(.caption).lineLimit(1)
                        }
                    }
                    if let t = entry.timer { (Text("⏱ \(t.label)  ") + Text(t.endsAt, style: .timer)).font(.caption.monospacedDigit()) }
                    doneLine
                    Spacer(minLength: 0)
                    Link(destination: URL(string: "violet://offline")!) { Text("Offline Violet ›").font(.caption2.weight(.semibold)).foregroundStyle(accent) }
                }
                Spacer(minLength: 0)
            }.widgetURL(URL(string: "violet://talk"))
        default:
            VStack(alignment: .leading, spacing: 6) {
                talkCircle
                Spacer(minLength: 0)
                Text(onlineText).font(.caption.weight(.semibold)).lineLimit(1)
                if finished != nil { doneLine }
                else if let t = entry.timer { (Text("⏱ ") + Text(t.endsAt, style: .timer)).font(.caption.monospacedDigit()) }
                else if !entry.brief.isEmpty { Text(entry.brief).font(.caption2).foregroundStyle(accent).lineLimit(2) }
                else { Text("Tap to talk").font(.caption2).foregroundStyle(.secondary) }
            }.widgetURL(URL(string: "violet://talk"))
        }
    }

    var talkCircle: some View {
        ZStack {
            Circle().fill(RadialGradient(colors: [.white, accent, Color(red: 0.4, green: 0.2, blue: 0.8)], center: .center, startRadius: 1, endRadius: 30))
            Image(systemName: "waveform").font(.system(size: 18, weight: .bold)).foregroundStyle(Color(red: 0.1, green: 0.05, blue: 0.2))
        }.frame(width: 50, height: 50)
    }
}

@main
struct VioletWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "VioletWidget", provider: Provider()) { entry in
            VioletWidgetView(entry: entry)
                .containerBackground(for: .widget) { Color(red: 0.06, green: 0.05, blue: 0.11) }
        }
        .configurationDisplayName("Violet")
        .description("See what Violet is working on, your morning brief, tap to talk, which computers are online, and your timer.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular])
    }
}
