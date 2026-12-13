// Violet for iPhone — app entry point.
// The app is a native shell around Violet's phone app, which your PC serves
// (over Tailscale). The shell adds: a real home-screen app, microphone and
// camera access without browser prompts every time, haptics, keeping the
// screen awake while you control your PC, and a place to set your PC's address.
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.backgroundColor = Theme.background
        window.rootViewController = MainViewController()
        window.makeKeyAndVisible()
        self.window = window
        return true
    }

    /// The iPhone camera scanned the QR code on your PC: violet://connect?host=…&code=123456
    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        guard url.scheme?.lowercased() == "violet" else { return false }
        (window?.rootViewController as? MainViewController)?.handleConnectLink(url)
        return true
    }
}

/// Colors that match the web app (mobile/app.css).
enum Theme {
    static let background = UIColor(red: 0.063, green: 0.055, blue: 0.110, alpha: 1)   // #100e1c
    static let surface = UIColor(red: 0.10, green: 0.09, blue: 0.17, alpha: 1)
    static let border = UIColor(white: 1, alpha: 0.10)
    static let text = UIColor(white: 0.96, alpha: 1)
    static let muted = UIColor(white: 0.66, alpha: 1)
    static let accent = UIColor(red: 0.70, green: 0.53, blue: 1.0, alpha: 1)            // #b388ff
}

/// Where your PC's address is kept. The iOS Settings app edits the same value.
enum Store {
    static let key = "violetURL"

    static var url: URL? {
        get { normalized(UserDefaults.standard.string(forKey: key) ?? "") }
        set { UserDefaults.standard.set(newValue?.absoluteString, forKey: key) }
    }

    /// "mypc.tail1234.ts.net" → https://mypc.tail1234.ts.net/
    static func normalized(_ raw: String) -> URL? {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return nil }
        if !s.lowercased().hasPrefix("http://") && !s.lowercased().hasPrefix("https://") { s = "https://" + s }
        guard var c = URLComponents(string: s), let host = c.host, !host.isEmpty else { return nil }
        c.path = "/"
        c.query = nil
        c.fragment = nil
        return c.url
    }
}
