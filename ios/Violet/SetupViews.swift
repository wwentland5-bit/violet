// Violet for iPhone — the native "set your PC's address" and "can't reach your PC" screens.
import UIKit

// MARK: - Shared pieces

private func label(_ text: String, size: CGFloat, weight: UIFont.Weight, color: UIColor) -> UILabel {
    let l = UILabel()
    l.text = text
    l.font = .systemFont(ofSize: size, weight: weight)
    l.textColor = color
    l.numberOfLines = 0
    l.textAlignment = .center
    return l
}

private func button(_ title: String, primary: Bool) -> UIButton {
    var c = primary ? UIButton.Configuration.filled() : UIButton.Configuration.gray()
    c.title = title
    c.cornerStyle = .large
    c.baseBackgroundColor = primary ? Theme.accent : Theme.surface
    c.baseForegroundColor = primary ? UIColor(red: 0.07, green: 0.03, blue: 0.12, alpha: 1) : Theme.text
    c.contentInsets = NSDirectionalEdgeInsets(top: 14, leading: 20, bottom: 14, trailing: 20)
    c.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { a in
        var a = a; a.font = .systemFont(ofSize: 17, weight: .semibold); return a
    }
    return UIButton(configuration: c)
}

/// The glowing orb from the app icon.
private final class OrbView: UIView {
    override class var layerClass: AnyClass { CAGradientLayer.self }
    override init(frame: CGRect) {
        super.init(frame: frame)
        let g = layer as! CAGradientLayer
        g.type = .radial
        g.colors = [UIColor(red: 0.93, green: 0.67, blue: 1, alpha: 1).cgColor,
                    UIColor(red: 0.59, green: 0.35, blue: 0.92, alpha: 1).cgColor,
                    UIColor(red: 0.41, green: 0.17, blue: 0.83, alpha: 1).cgColor]
        g.locations = [0, 0.5, 1]
        g.startPoint = CGPoint(x: 0.33, y: 0.3)
        g.endPoint = CGPoint(x: 1.15, y: 1.15)
        layer.shadowColor = Theme.accent.cgColor
        layer.shadowOpacity = 0.8
        layer.shadowRadius = 28
        layer.shadowOffset = .zero
    }
    required init?(coder: NSCoder) { fatalError() }
    override func layoutSubviews() { super.layoutSubviews(); layer.cornerRadius = bounds.width / 2 }
}

// MARK: - First launch: your PC's address

final class SetupView: UIView, UITextFieldDelegate {
    var onConnect: ((URL) -> Void)?
    var onCancel: (() -> Void)?
    private let field = UITextField()
    private let cancelButton = button("Cancel", primary: false)
    private let status = label("", size: 14, weight: .regular, color: Theme.muted)
    private let connectButton = button("Connect", primary: true)
    private var bottom: NSLayoutConstraint!

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = Theme.background

        // The orb, centred in a full-width holder
        let orb = OrbView()
        orb.translatesAutoresizingMaskIntoConstraints = false
        let orbHolder = UIView()
        orbHolder.addSubview(orb)
        NSLayoutConstraint.activate([
            orb.widthAnchor.constraint(equalToConstant: 84),
            orb.heightAnchor.constraint(equalToConstant: 84),
            orb.centerXAnchor.constraint(equalTo: orbHolder.centerXAnchor),
            orb.topAnchor.constraint(equalTo: orbHolder.topAnchor),
            orb.bottomAnchor.constraint(equalTo: orbHolder.bottomAnchor)
        ])

        let title = label("Connect a computer", size: 26, weight: .bold, color: Theme.text)
        let sub = label("Easiest: on the computer, open Violet → Settings → Phone & calls → Connect iPhone app and scan the QR with your camera. Or type its address (it ends in .ts.net). Windows and Mac both work.",
                        size: 15, weight: .regular, color: Theme.muted)

        field.placeholder = "yourpc.tail1234.ts.net"
        field.keyboardType = .URL
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.returnKeyType = .go
        field.textContentType = .URL
        field.clearButtonMode = .whileEditing
        field.textColor = Theme.text
        field.font = .systemFont(ofSize: 17)
        field.backgroundColor = Theme.surface
        field.layer.cornerRadius = 14
        field.layer.borderWidth = 1
        field.layer.borderColor = Theme.border.cgColor
        field.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 14, height: 1))
        field.leftViewMode = .always
        field.heightAnchor.constraint(equalToConstant: 52).isActive = true
        field.delegate = self
        field.attributedPlaceholder = NSAttributedString(string: field.placeholder ?? "", attributes: [.foregroundColor: Theme.muted.withAlphaComponent(0.6)])

        connectButton.addTarget(self, action: #selector(tapConnect), for: .touchUpInside)
        cancelButton.addTarget(self, action: #selector(tapCancel), for: .touchUpInside)
        cancelButton.isHidden = true

        let stack = UIStackView(arrangedSubviews: [orbHolder, title, sub, field, connectButton, cancelButton, status])
        stack.axis = .vertical
        stack.alignment = .fill
        stack.spacing = 16
        stack.setCustomSpacing(28, after: orbHolder)
        stack.setCustomSpacing(8, after: title)
        stack.setCustomSpacing(28, after: sub)
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        bottom = stack.bottomAnchor.constraint(lessThanOrEqualTo: keyboardLayoutGuide.topAnchor, constant: -20)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: readableContentGuide.leadingAnchor, constant: 8),
            stack.trailingAnchor.constraint(equalTo: readableContentGuide.trailingAnchor, constant: -8),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor).withPriority(.defaultLow),
            stack.topAnchor.constraint(greaterThanOrEqualTo: safeAreaLayoutGuide.topAnchor, constant: 20),
            bottom
        ])
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(dismissKeyboard)))
    }
    required init?(coder: NSCoder) { fatalError() }

    func prefill(_ url: URL?, canCancel: Bool = false) {
        field.text = url?.host
        cancelButton.isHidden = !canCancel
        status.text = ""
        status.textColor = Theme.muted
        connectButton.isEnabled = true
    }

    @objc private func dismissKeyboard() { endEditing(true) }
    @objc private func tapCancel() { endEditing(true); onCancel?() }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool { tapConnect(); return true }

    /// Check the address really is Violet before saving it.
    @objc private func tapConnect() {
        guard let url = Store.normalized(field.text ?? "") else {
            fail("Type your PC's address first, like yourpc.tail1234.ts.net")
            return
        }
        endEditing(true)
        connectButton.isEnabled = false
        status.textColor = Theme.muted
        status.text = "Checking \(url.host ?? "")…"
        var req = URLRequest(url: url.appendingPathComponent("manifest.webmanifest"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        req.httpMethod = "GET"
        URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self else { return }
                self.connectButton.isEnabled = true
                if let error {
                    self.fail("Couldn't reach it: \(error.localizedDescription) Is Tailscale on, and is Violet running on your PC?")
                    return
                }
                let ok = (response as? HTTPURLResponse)?.statusCode == 200 &&
                    String(data: data ?? Data(), encoding: .utf8)?.contains("Violet") == true
                if ok { self.onConnect?(url) }
                else { self.fail("Something answered, but it isn't Violet. Check the address in Violet's settings on your PC.") }
            }
        }.resume()
    }

    private func fail(_ text: String) {
        status.textColor = UIColor(red: 1, green: 0.55, blue: 0.55, alpha: 1)
        status.text = text
        UINotificationFeedbackGenerator().notificationOccurred(.error)
    }
}

// MARK: - Can't reach the PC

final class OfflineView: UIView {
    var onRetry: (() -> Void)?
    var onChange: (() -> Void)?
    private let detail = label("", size: 15, weight: .regular, color: Theme.muted)

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = Theme.background
        let title = label("Can't reach your PC", size: 24, weight: .bold, color: Theme.text)
        let retry = button("Try again", primary: true)
        let change = button(Store.computers.count > 1 ? "Switch computer" : "Change address", primary: false)
        retry.addTarget(self, action: #selector(tapRetry), for: .touchUpInside)
        change.addTarget(self, action: #selector(tapChange), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [title, detail, retry, change])
        stack.axis = .vertical
        stack.spacing = 14
        stack.setCustomSpacing(26, after: detail)
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: readableContentGuide.leadingAnchor, constant: 8),
            stack.trailingAnchor.constraint(equalTo: readableContentGuide.trailingAnchor, constant: -8),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor)
        ])
    }
    required init?(coder: NSCoder) { fatalError() }

    func show(address: String, error: Error) {
        detail.text = "Make sure your PC is on with Violet running, and Tailscale is on for this phone.\n\n\(address)\n\(error.localizedDescription)"
    }

    @objc private func tapRetry() { onRetry?() }
    @objc private func tapChange() { onChange?() }
}

private extension NSLayoutConstraint {
    func withPriority(_ p: UILayoutPriority) -> NSLayoutConstraint { priority = p; return self }
}
