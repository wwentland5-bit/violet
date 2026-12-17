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
    static func confirm(_ reason: String, done: @escaping (Bool) -> Void) {
        let c = LAContext()
        c.localizedFallbackTitle = "Use Passcode"
        var err: NSError?
        guard c.canEvaluatePolicy(.deviceOwnerAuthentication, error: &err) else { done(true); return }
        c.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
            DispatchQueue.main.async { done(ok) }
        }
    }
}

/// Covers the app until you unlock it.
final class LockView: UIView {
    var onUnlock: (() -> Void)?
    private let button = UIButton(type: .system)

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
        let stack = UIStackView(arrangedSubviews: [orb, title, button])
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

    @objc func unlock() {
        Security.confirm("Unlock Violet") { [weak self] ok in if ok { self?.onUnlock?() } }
    }
}
