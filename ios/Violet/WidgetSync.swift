// Shares what the Home/Lock Screen widget shows (computer list, running timer)
// through the App Group. Harmless when the App Group isn't there.
import Foundation
import WidgetKit

enum WidgetSync {
    private static let group = "group.com.wentland.violet"

    static func update() {
        guard let d = UserDefaults(suiteName: group) else { return }
        let list = Store.computers.map { ["name": $0.display, "url": $0.url, "os": $0.os] }
        d.set(try? JSONSerialization.data(withJSONObject: list), forKey: "widget.computers")
        if let t = OfflineStore.timers.sorted(by: { $0.endsAt < $1.endsAt }).first {
            struct T: Codable { var label: String; var endsAt: Date }
            d.set(try? JSONEncoder().encode(T(label: t.label, endsAt: t.endsAt)), forKey: "widget.timer")
        } else { d.removeObject(forKey: "widget.timer") }
        d.set(true, forKey: "widget.ready")
        WidgetCenter.shared.reloadAllTimelines()
    }

    private static var lastReload = Date.distantPast
    private static var lastActive = false
    /// Violet's task progress from the phone screens → widgets (reloads at most every 5 s, or when it starts/finishes)
    static func task(_ t: [String: Any]) {
        guard let d = UserDefaults(suiteName: group) else { return }
        var j = t
        j["updated"] = Date().timeIntervalSince1970
        d.set(try? JSONSerialization.data(withJSONObject: j), forKey: "widget.task")
        let active = t["active"] as? Bool ?? false
        if active != lastActive || Date().timeIntervalSince(lastReload) > 5 {
            lastActive = active; lastReload = Date()
            WidgetCenter.shared.reloadAllTimelines()
        }
    }
    /// Personalize → Task progress: "Bar only" = widgets without words
    static func progressMode(_ mode: String) {
        guard let d = UserDefaults(suiteName: group) else { return }
        d.set(mode != "bar", forKey: "widget.words")
        WidgetCenter.shared.reloadAllTimelines()
    }
}
