// Violet for iPhone — update check.
// iOS doesn't let a sideloaded app replace itself, so this does the next best
// thing: when the app opens, it reads the update feed (altstore.json in the repo,
// updated by GitHub Actions on every iPhone release). If a newer version exists,
// it asks "Download?" and opens the .ipa link, so you can sign and install it.
import UIKit

enum Updater {
    static let feedURL = URL(string: "https://raw.githubusercontent.com/wwentland5-bit/violet/main/altstore.json")!
    private static let lastCheckKey = "updateLastCheck"
    private static let skippedKey = "updateSkippedVersion"

    static var currentVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
    }

    /// "1.10.0" > "1.9.2"
    static func isNewer(_ a: String, than b: String) -> Bool {
        let pa = a.split(separator: ".").map { Int($0) ?? 0 }
        let pb = b.split(separator: ".").map { Int($0) ?? 0 }
        for i in 0..<max(pa.count, pb.count) {
            let x = i < pa.count ? pa[i] : 0, y = i < pb.count ? pb[i] : 0
            if x != y { return x > y }
        }
        return false
    }

    /// Checks at most every 6 hours unless `force` (the "Check for updates" setting).
    static func check(from vc: UIViewController, force: Bool = false) {
        let defaults = UserDefaults.standard
        let last = defaults.double(forKey: lastCheckKey)
        if !force && Date().timeIntervalSince1970 - last < 6 * 3600 { return }
        defaults.set(Date().timeIntervalSince1970, forKey: lastCheckKey)

        var req = URLRequest(url: feedURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        req.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        URLSession.shared.dataTask(with: req) { data, _, _ in
            guard let data,
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let app = (json["apps"] as? [[String: Any]])?.first,
                  let versions = app["versions"] as? [[String: Any]] else {
                if force { DispatchQueue.main.async { tell(vc, "Couldn't check for updates right now.") } }
                return
            }
            // Newest by version number, not by list order
            let newest = versions.max { isNewer(($1["version"] as? String) ?? "0", than: ($0["version"] as? String) ?? "0") }
            guard let newest,
                  let version = newest["version"] as? String,
                  let link = (newest["downloadURL"] as? String).flatMap(URL.init(string:)) else { return }
            DispatchQueue.main.async {
                guard isNewer(version, than: currentVersion) else {
                    if force { tell(vc, "You're up to date (Violet \(currentVersion)).") }
                    return
                }
                if !force && defaults.string(forKey: skippedKey) == version { return }
                let notes = (newest["localizedDescription"] as? String) ?? ""
                let a = UIAlertController(title: "Violet \(version) is available",
                                          message: "\(notes)\n\nYou have \(currentVersion). Download it, then sign and install it like before.",
                                          preferredStyle: .alert)
                a.addAction(UIAlertAction(title: "Skip this version", style: .cancel) { _ in defaults.set(version, forKey: skippedKey) })
                a.addAction(UIAlertAction(title: "Later", style: .default))
                a.addAction(UIAlertAction(title: "Download", style: .default) { _ in UIApplication.shared.open(link) })
                a.preferredAction = a.actions.last
                present(a, from: vc)
            }
        }.resume()
    }

    private static func tell(_ vc: UIViewController, _ text: String) {
        let a = UIAlertController(title: nil, message: text, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default))
        present(a, from: vc)
    }

    /// Present on top of whatever is showing (another alert may already be up).
    private static func present(_ a: UIAlertController, from vc: UIViewController) {
        var top = vc
        while let p = top.presentedViewController { top = p }
        top.present(a, animated: true)
    }
}
