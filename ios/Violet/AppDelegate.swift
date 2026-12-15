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

/// One computer running Violet (Windows or Mac).
struct Computer: Codable, Equatable {
    var url: String          // https://name.tailXXXX.ts.net/
    var name: String         // what the PC calls itself, e.g. "DESKTOP-1GF5ZQE"
    var os: String           // "Windows", "macOS", "Linux" (from the PC), or ""
    var label: String { os.isEmpty ? name : "\(name) (\(os))" }
}

/// Your computers and which one is open. The iOS Settings app edits the current address.
enum Store {
    static let key = "violetURL"              // current computer (also shown in iOS Settings)
    private static let listKey = "violetComputers"

    /// The computer that's open now. Setting it adds it to the list if it's new.
    static var url: URL? {
        get { normalized(UserDefaults.standard.string(forKey: key) ?? "") }
        set {
            UserDefaults.standard.set(newValue?.absoluteString, forKey: key)
            if let u = newValue, !computers.contains(where: { $0.url == u.absoluteString }) {
                computers.append(Computer(url: u.absoluteString, name: u.host?.components(separatedBy: ".").first ?? "Computer", os: ""))
            }
        }
    }

    static var computers: [Computer] {
        get {
            var list = (UserDefaults.standard.data(forKey: listKey)).flatMap { try? JSONDecoder().decode([Computer].self, from: $0) } ?? []
            // First run after updating from the one-computer version
            if list.isEmpty, let u = normalized(UserDefaults.standard.string(forKey: key) ?? "") {
                list = [Computer(url: u.absoluteString, name: u.host?.components(separatedBy: ".").first ?? "Computer", os: "")]
            }
            return list
        }
        set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: listKey) }
    }

    static var current: Computer? { computers.first { $0.url == url?.absoluteString } }

    /// The PC told us its real name and OS.
    static func updateCurrent(name: String, os: String) {
        guard let u = url?.absoluteString else { return }
        var list = computers
        if let i = list.firstIndex(where: { $0.url == u }) {
            if !name.isEmpty { list[i].name = String(name.prefix(40)) }
            if !os.isEmpty { list[i].os = String(os.prefix(20)) }
            computers = list
        }
    }

    /// Forget a computer. Returns the one to open next (or nil → setup screen).
    static func remove(_ c: Computer) -> URL? {
        computers = computers.filter { $0.url != c.url }
        let next = computers.first.flatMap { URL(string: $0.url) }
        UserDefaults.standard.set(next?.absoluteString, forKey: key)
        return next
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
