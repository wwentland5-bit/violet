// Violet for iPhone — Face ID / Touch ID / passcode lock.
//
// Two switches (⚙ → Security):
//   • Face ID for risky actions (on by default): restart, shut down, sleep, lock,
//     turning server mode off, and controlling a computer's screen.
//   • Lock Violet when it opens (off by default): Face ID every time you open the
//     app after it was away for over a minute.
// Uses .deviceOwnerAuthentication, so the phone passcode works if Face ID fails.
import UIKit
import LocalAuthentication

enum Security {
    private static let riskyKey = "faceIdRisky", openKey = "faceIdOpen"
    static var risky: Bool {
        get { UserDefaults.standard.object(forKey: riskyKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: riskyKey) }
    }
    static var lockOnOpen: Bool {
        get { UserDefaults.standard.bool(forKey: openKey) }
        set { UserDefaults.standard.set(newValue, forKey: openKey) }
    }
    /// How long Violet can be in the background before it locks again (seconds). 0 = right away.
    static var lockAfter: Int {
        get { UserDefaults.standard.object(forKey: "faceIdLockAfter") as? Int ?? 60 }
        set { UserDefaults.standard.set(newValue, forKey: "faceIdLockAfter") }
    }
    /// After one Face ID, risky actions don't ask again for 2 minutes
    static var rememberApproval: Bool {
        get { UserDefaults.standard.object(forKey: "faceIdRemember") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "faceIdRemember") }
    }
    /// Cover Violet in the app switcher so nobody can peek at your chats
    static var hideInSwitcher: Bool {
        get { UserDefaults.standard.object(forKey: "faceIdHideSwitcher") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "faceIdHideSwitcher") }
    }
    static func afterLabel(_ s: Int) -> String { s == 0 ? "Right away" : s < 120 ? "After 1 minute" : "After \(s / 60) minutes" }

    /// True while the Face ID sheet is up. The sheet makes iOS say the app "left" and
    /// "came back" — that must NOT count as reopening Violet (that was the Face ID loop).
    private(set) static var busy = false
    private(set) static var lastAuthEnded = Date.distantPast
    private static var approvedAt = Date.distantPast
    static var justAuthenticated: Bool { busy || Date().timeIntervalSince(lastAuthEnded) < 4 }
    private static var waiters: [(Bool) -> Void] = []

    /// "Face ID", "Touch ID" or "Passcode", for labels.
    static var methodName: String {
        let c = LAContext()
        _ = c.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        switch c.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        default: return "Passcode"
        }
    }

    /// Ask for Face ID (or the passcode). No lock set up on the phone → allowed.
    /// `reuse`: skip the prompt if Face ID passed in the last 2 minutes (risky actions only).
    static func confirm(_ reason: String, reuse: Bool = false, done: @escaping (Bool) -> Void) {
        if reuse, rememberApproval, Date().timeIntervalSince(approvedAt) < 120 { done(true); return }
        if busy { waiters.append(done); return }   // one Face ID sheet at a time; others share its answer
        let c = LAContext()
        c.localizedFallbackTitle = "Use Passcode"
        var err: NSError?
        guard c.canEvaluatePolicy(.deviceOwnerAuthentication, error: &err) else { done(true); return }
        busy = true
        c.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
            DispatchQueue.main.async {
                busy = false
                lastAuthEnded = Date()
                if ok { approvedAt = Date() }
                done(ok)
                let w = waiters; waiters = []
                w.forEach { $0(ok) }
            }
        }
    }
}

/// Covers the app until you unlock it.
final class LockView: UIView {
    var onUnlock: (() -> Void)?
    private let button = UIButton(type: .system)
    private let hint = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = Theme.background
        let orb = UIView()
        orb.backgroundColor = Theme.accent
        orb.layer.cornerRadius = 36
        orb.layer.shadowColor = Theme.accent.cgColor
        orb.layer.shadowRadius = 26
        orb.layer.shadowOpacity = 0.7
        orb.layer.shadowOffset = .zero
        let title = UILabel()
        title.text = "Violet is locked"
        title.font = .systemFont(ofSize: 24, weight: .bold)
        title.textColor = Theme.text
        var cfg = UIButton.Configuration.filled()
        cfg.title = "Unlock with \(Security.methodName)"
        cfg.cornerStyle = .large
        cfg.baseBackgroundColor = Theme.accent
        cfg.baseForegroundColor = UIColor(red: 0.07, green: 0.03, blue: 0.12, alpha: 1)
        cfg.contentInsets = NSDirectionalEdgeInsets(top: 14, leading: 22, bottom: 14, trailing: 22)
        button.configuration = cfg
        button.addTarget(self, action: #selector(unlock), for: .touchUpInside)
        hint.font = .systemFont(ofSize: 14)
        hint.textColor = Theme.muted
        hint.numberOfLines = 0
        hint.textAlignment = .center
        let stack = UIStackView(arrangedSubviews: [orb, title, button, hint])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 26
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            orb.widthAnchor.constraint(equalToConstant: 72), orb.heightAnchor.constraint(equalToConstant: 72),
            stack.centerXAnchor.constraint(equalTo: centerXAnchor), stack.centerYAnchor.constraint(equalTo: centerYAnchor)
        ])
    }
    required init?(coder: NSCoder) { fatalError() }

    private var autoAsked = false
    /// The automatic Face ID when the lock appears: only once, then it waits for the button
    func autoUnlock() { guard !autoAsked else { return }; autoAsked = true; unlock() }

    @objc func unlock() {
        Security.confirm("Unlock Violet") { [weak self] ok in
            if ok { self?.onUnlock?() }
            else { self?.hint.text = "Not unlocked. Tap the button to try again." }
        }
    }
}

/// Plain cover shown in the app switcher (no Face ID, just hides what's on screen).
final class PrivacyCover: UIView {
    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = Theme.background
        let l = UILabel()
        l.text = "Violet"
        l.font = .systemFont(ofSize: 30, weight: .bold)
        l.textColor = Theme.accent
        l.translatesAutoresizingMaskIntoConstraints = false
        addSubview(l)
        NSLayoutConstraint.activate([l.centerXAnchor.constraint(equalTo: centerXAnchor), l.centerYAnchor.constraint(equalTo: centerYAnchor)])
    }
    required init?(coder: NSCoder) { fatalError() }
}
