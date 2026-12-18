// Violet widgets: Home Screen (small, medium) and Lock Screen.
// Shows how many of your computers are online, your running timer, and a
// tap-to-talk button. The app shares its computer list and timer through the
// App Group "group.com.wentland.violet". If your signer drops the App Group,
// the widget still works as a Talk / Offline button.
import WidgetKit
import SwiftUI

private let group = "group.com.wentland.violet"
private let accent = Color(red: 0.70, green: 0.53, blue: 1.0)

struct ComputerInfo: Codable { var name: String; var url: String; var os: String }
struct TimerInfo: Codable { var label: String; var endsAt: Date }

struct VioletEntry: TimelineEntry {
    let date: Date
    let computers: [(name: String, online: Bool)]
    let timer: TimerInfo?
    let shared: Bool          // false = no App Group data (signer dropped it)
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> VioletEntry {
        VioletEntry(date: Date(), computers: [("Gaming PC", true), ("Server", true)], timer: TimerInfo(label: "Pizza", endsAt: Date().addingTimeInterval(540)), shared: true)
    }
    func getSnapshot(in context: Context, completion: @escaping (VioletEntry) -> Void) {
        context.isPreview ? completion(placeholder(in: context)) : load(completion)
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<VioletEntry>) -> Void) {
        load { e in
            var next = Date().addingTimeInterval(15 * 60)
            if let t = e.timer, t.endsAt > Date(), t.endsAt < next { next = t.endsAt.addingTimeInterval(1) }
            completion(Timeline(entries: [e], policy: .after(next)))
        }
    }

    /// Read what the app shared, then ask each computer if it's online (4 s each, in parallel)
    private func load(_ done: @escaping (VioletEntry) -> Void) {
        let d = UserDefaults(suiteName: group)
        let list = (d?.data(forKey: "widget.computers")).flatMap { try? JSONDecoder().decode([ComputerInfo].self, from: $0) } ?? []
        var timer = (d?.data(forKey: "widget.timer")).flatMap { try? JSONDecoder().decode(TimerInfo.self, from: $0) }
        if let t = timer, t.endsAt <= Date() { timer = nil }
        guard !list.isEmpty else { done(VioletEntry(date: Date(), computers: [], timer: timer, shared: d?.bool(forKey: "widget.ready") ?? false)); return }
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 4; cfg.timeoutIntervalForResource = 6
        let session = URLSession(configuration: cfg)
        var results = Array(repeating: false, count: list.count)
        let g = DispatchGroup()
        for (i, c) in list.prefix(4).enumerated() {
            guard let u = URL(string: c.url)?.appendingPathComponent("manifest.webmanifest") else { continue }
            g.enter()
            session.dataTask(with: u) { _, resp, _ in
                results[i] = (resp as? HTTPURLResponse)?.statusCode == 200
                g.leave()
            }.resume()
        }
        g.notify(queue: .main) {
            done(VioletEntry(date: Date(), computers: list.prefix(4).enumerated().map { ($0.element.name, results[$0.offset]) }, timer: timer, shared: true))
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

    var body: some View {
        switch family {
        case .accessoryCircular:
            ZStack { AccessoryWidgetBackground(); Image(systemName: "waveform").font(.title2) }
                .widgetURL(URL(string: "violet://talk"))
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 2) {
                Text("Violet").font(.headline)
                Text(onlineText).font(.caption)
                if let t = entry.timer { Text("⏱ \(t.label) ") + Text(t.endsAt, style: .timer) }
            }.widgetURL(URL(string: "violet://talk"))
        case .systemMedium:
            HStack(spacing: 14) {
                talkCircle
                VStack(alignment: .leading, spacing: 5) {
                    Text(onlineText).font(.subheadline.weight(.semibold))
                    ForEach(Array(entry.computers.prefix(3).enumerated()), id: \.offset) { _, c in
                        HStack(spacing: 6) {
                            Circle().fill(c.online ? Color.green : Color.red).frame(width: 7, height: 7)
                            Text(c.name).font(.caption).lineLimit(1)
                        }
                    }
                    if let t = entry.timer { (Text("⏱ \(t.label)  ") + Text(t.endsAt, style: .timer)).font(.caption.monospacedDigit()) }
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
                if let t = entry.timer { (Text("⏱ ") + Text(t.endsAt, style: .timer)).font(.caption.monospacedDigit()) }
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
        .description("Tap to talk, see which computers are online, and your timer.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular])
    }
}
