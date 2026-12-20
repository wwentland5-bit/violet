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
        WatchBridge.shared.start()   // Apple Watch app talks to your computer through here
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

/// One computer running Violet (Windows, Mac or Linux).
struct Computer: Codable, Equatable {
    var url: String          // https://name.tailXXXX.ts.net/
    var name: String         // what the PC calls itself, e.g. "DESKTOP-1GF5ZQE"
    var os: String           // "Windows", "macOS", "Linux" (from the PC), or ""
    var version: String? = nil   // Violet version on that computer
    var nickname: String? = nil  // your own name for it ("Gaming PC")
    var macs: [String]? = nil    // network card addresses, to wake it when it sleeps
    var display: String { (nickname?.isEmpty == false ? nickname! : name) }
    var label: String { os.isEmpty ? display : "\(display) (\(os))" }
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
        set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: listKey); WidgetSync.update() }
    }

    static var current: Computer? { computers.first { $0.url == url?.absoluteString } }

    /// The open PC told us its real name, OS and Violet version.
    static func updateCurrent(name: String, os: String, version: String = "") {
        guard let u = url?.absoluteString else { return }
        update(url: u, name: name, os: os, version: version)
    }

    static func update(url u: String, name: String, os: String, version: String, macs: [String] = []) {
        var list = computers
        guard let i = list.firstIndex(where: { $0.url == u }) else { return }
        var c = list[i]
        if !macs.isEmpty { c.macs = Array(macs.prefix(8)) }
        if !name.isEmpty { c.name = String(name.prefix(40)) }
        if !os.isEmpty { c.os = String(os.prefix(20)) }
        if !version.isEmpty { c.version = String(version.prefix(20)) }
        if c != list[i] { list[i] = c; computers = list }
    }

    /// Your own name for a computer ("" → its real name again).
    static func rename(url u: String, to nick: String) {
        var list = computers
        guard let i = list.firstIndex(where: { $0.url == u }) else { return }
        let t = nick.trimmingCharacters(in: .whitespacesAndNewlines)
        list[i].nickname = t.isEmpty ? nil : String(t.prefix(40))
        computers = list
    }

    /// Add a computer to the list without opening it.
    static func add(_ c: Computer) {
        guard !computers.contains(where: { $0.url == c.url }) else { return }
        computers.append(c)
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
