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
}
