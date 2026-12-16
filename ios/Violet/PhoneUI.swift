// Violet for iPhone — the newest phone screens, straight from GitHub.
//
// Every Violet release includes violet-phone.html: the whole phone app in one
// file. The app keeps a copy, refreshes it every few hours, and shows it ON TOP
// of whichever computer is open (the page counts as that computer's site, so
// pairing, chats, the microphone and screen control work exactly as before).
// So new phone screens arrive even when a computer still runs an older Violet.
//
// If the computer's own Violet is newer than the downloaded copy, its own
// screens are used instead. No copy yet (first launch, no internet)? Same.
import Foundation

enum PhoneUI {
    static let source = URL(string: "https://github.com/wwentland5-bit/violet/releases/latest/download/violet-phone.html")!
    private static let checkedKey = "phoneUIChecked"

    private static var fileURL: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("violet-phone.html")
    }

    /// The saved copy and its version, if there is one.
    static var cached: (html: String, version: String)? {
        guard let html = try? String(contentsOf: fileURL, encoding: .utf8) else { return nil }
        let v = version(of: html)
        return v.isEmpty ? nil : (html, v)
    }

    /// <meta name="violet-ui" content="4.19.0">
    static func version(of html: String) -> String {
        guard let r = html.range(of: "name=\"violet-ui\" content=\"") else { return "" }
        let rest = html[r.upperBound...]
        guard let end = rest.firstIndex(of: "\"") else { return "" }
        return String(rest[..<end]).filter { $0.isNumber || $0 == "." }
    }

    /// Download a newer copy (at most every 3 hours unless forced).
    static func refresh(force: Bool = false, done: ((String?) -> Void)? = nil) {
        let d = UserDefaults.standard
        if !force, Date().timeIntervalSince1970 - d.double(forKey: checkedKey) < 3 * 3600 { done?(nil); return }
        d.set(Date().timeIntervalSince1970, forKey: checkedKey)
        var req = URLRequest(url: source, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        req.setValue("VioletiOS/\(Updater.currentVersion)", forHTTPHeaderField: "User-Agent")
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            var saved: String?
            if (resp as? HTTPURLResponse)?.statusCode == 200, let data, data.count < 4_000_000,
               let html = String(data: data, encoding: .utf8), html.contains("</html>") {
                let v = version(of: html)
                // Only keep it if it's a real bundle and not older than what we have
                if !v.isEmpty, cached.map({ !versionIsNewer($0.version, than: v) }) ?? true {
                    if (try? data.write(to: fileURL, options: .atomic)) != nil { saved = v }
                }
            }
            DispatchQueue.main.async { done?(saved) }
        }.resume()
    }
}
