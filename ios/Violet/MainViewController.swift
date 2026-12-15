// Violet for iPhone — the main screen.
// Three states:
//   1. Setup: type your PC's Violet address (first launch, or "Change address").
//   2. Web: Violet's phone app in a full-screen web view.
//   3. Offline: can't reach the PC → Retry / Change address.
import UIKit
import WebKit
import AVFoundation

final class MainViewController: UIViewController {
    private var webView: WKWebView!
    private let setupView = SetupView()
    private let offlineView = OfflineView()
    private var loadedURL: URL?

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background
        buildWebView()

        for v in [setupView, offlineView] as [UIView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(v)
            NSLayoutConstraint.activate([
                v.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                v.trailingAnchor.constraint(equalTo: view.trailingAnchor),
                v.topAnchor.constraint(equalTo: view.topAnchor),
                v.bottomAnchor.constraint(equalTo: view.bottomAnchor)
            ])
            v.isHidden = true
        }
        setupView.onConnect = { [weak self] url in self?.connect(to: url) }
        setupView.onCancel = { [weak self] in self?.reload() }
        offlineView.onRetry = { [weak self] in self?.reload() }
        // With more than one computer, "Change" offers the switcher instead
        offlineView.onChange = { [weak self] in
            if Store.computers.count > 1 { self?.showAppSettings() } else { self?.showSetup() }
        }

        // Talking to Violet + hearing replies: play through the speaker, mix politely.
        try? AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .default,
                                                         options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP])

        // Address changed in the iOS Settings app while we were in the background
        NotificationCenter.default.addObserver(self, selector: #selector(appBecameActive),
                                               name: UIApplication.didBecomeActiveNotification, object: nil)

        if let url = Store.url { load(url) } else { showSetup() }
        UserDefaults.standard.set(Updater.currentVersion, forKey: "appVersion")  // shown in iPhone Settings → Violet
    }

    private var checkedOnLaunch = false
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if !checkedOnLaunch { checkedOnLaunch = true; Updater.check(from: self) }
    }

    // MARK: - Web view

    private func buildWebView() {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []    // Violet's voice plays right away
        config.websiteDataStore = .default()                    // keeps your pairing between launches
        let bridge = config.userContentController
        bridge.add(WeakHandler(self), name: "violet")           // window.webkit.messageHandlers.violet
        // Let the web app know it's inside the native app
        bridge.addUserScript(WKUserScript(source: "window.VioletNative = { version: '\(Updater.currentVersion)' };",
                                          injectionTime: .atDocumentStart, forMainFrameOnly: true))

        webView = WKWebView(frame: .zero, configuration: config)
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.isOpaque = false
        webView.backgroundColor = Theme.background
        webView.scrollView.backgroundColor = Theme.background
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never   // the page handles the notch itself
        webView.allowsBackForwardNavigationGestures = false
        webView.navigationDelegate = self
        webView.uiDelegate = self
        if #available(iOS 16.4, *) { webView.isInspectable = true }  // Safari → Develop menu, for debugging
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
    }

    private func load(_ url: URL) {
        loadedURL = url
        setupView.isHidden = true
        offlineView.isHidden = true
        webView.isHidden = false
        webView.load(URLRequest(url: url, cachePolicy: .reloadRevalidatingCacheData, timeoutInterval: 15))
    }

    private func reload() {
        guard let url = Store.url else { showSetup(); return }
        load(url)
    }

    private func connect(to url: URL) {
        Store.url = url
        load(url)
    }

    /// The ⚙ menu inside the app: your computers, updates, reload.
    private func showAppSettings() {
        let current = Store.current
        let sheet = UIAlertController(title: "Violet \(Updater.currentVersion)",
                                      message: "Connected to \(current?.label ?? Store.url?.host ?? "nothing yet")", preferredStyle: .actionSheet)
        // Switch between computers (Windows, Mac…)
        for c in Store.computers where c.url != current?.url {
            sheet.addAction(UIAlertAction(title: "Switch to \(c.label)", style: .default) { [weak self] _ in
                guard let u = URL(string: c.url) else { return }
                Store.url = u
                self?.load(u)
                UISelectionFeedbackGenerator().selectionChanged()
            })
        }
        sheet.addAction(UIAlertAction(title: "Add a computer", style: .default) { [weak self] _ in self?.showSetup(adding: true) })
        sheet.addAction(UIAlertAction(title: "Check for updates", style: .default) { [weak self] _ in
            guard let self else { return }
            Updater.check(from: self, force: true)
        })
        sheet.addAction(UIAlertAction(title: "Reload", style: .default) { [weak self] _ in self?.reload() })
        if let current {
            sheet.addAction(UIAlertAction(title: "Remove \(current.name)", style: .destructive) { [weak self] _ in
                self?.confirmRemove(current)
            })
        }
        sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        if let pop = sheet.popoverPresentationController {   // iPad
            pop.sourceView = view
            pop.sourceRect = CGRect(x: view.bounds.maxX - 60, y: view.safeAreaInsets.top + 30, width: 1, height: 1)
        }
        present(sheet, animated: true)
    }

    private func confirmRemove(_ c: Computer) {
        let a = UIAlertController(title: "Remove \(c.name)?", message: "You can add it again any time by scanning its QR code.", preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        a.addAction(UIAlertAction(title: "Remove", style: .destructive) { [weak self] _ in
            if let next = Store.remove(c) { self?.load(next) } else { self?.showSetup() }
        })
        present(a, animated: true)
    }

    /// violet://connect?host=desktop-1gf5zqe.tail2f8439.ts.net&code=123456
    /// Saves the address and opens the phone app with the pairing code, which pairs by itself.
    func handleConnectLink(_ link: URL) {
        let items = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let value = { (name: String) in items.first(where: { $0.name == name })?.value ?? "" }
        guard let base = Store.normalized(value("host")) else { return }
        let code = value("code").filter(\.isNumber)
        Store.url = base
        loadViewIfNeeded()
        var c = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        if code.count == 6 { c.queryItems = [URLQueryItem(name: "pair", value: code)] }
        if let target = c.url {
            loadedURL = base
            setupView.isHidden = true
            offlineView.isHidden = true
            webView.isHidden = false
            webView.load(URLRequest(url: target, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20))
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        }
    }

    private func showSetup(adding: Bool = false) {
        UIApplication.shared.isIdleTimerDisabled = false
        setupView.prefill(adding ? nil : Store.url, canCancel: Store.url != nil)
        setupView.isHidden = false
        offlineView.isHidden = true
        view.bringSubviewToFront(setupView)
    }

    private func showOffline(_ error: Error) {
        offlineView.show(address: Store.url?.host ?? "", error: error)
        offlineView.isHidden = false
        view.bringSubviewToFront(offlineView)
    }

    @objc private func appBecameActive() {
        // "Check for updates now" switch in iPhone Settings → Violet
        let d = UserDefaults.standard
        if d.bool(forKey: "checkUpdatesNow") { d.set(false, forKey: "checkUpdatesNow"); Updater.check(from: self, force: true) }
        else { Updater.check(from: self) }
        // Address edited in iOS Settings → reload with the new one
        if let url = Store.url, url != loadedURL, setupView.isHidden { load(url) }
        // Came back after the PC was unreachable → try again automatically
        else if !offlineView.isHidden { reload() }
    }

    // MARK: - Messages from the web app

    fileprivate func handle(_ body: Any) {
        guard let msg = body as? [String: Any] else { return }
        if let h = msg["haptic"] as? String {
            switch h {
            case "heavy": UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
            case "medium": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
            case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
            default: UIImpactFeedbackGenerator(style: .light).impactOccurred()
            }
        }
        // Screen view open → don't let the phone dim and lock while you control the PC
        if let awake = msg["keepAwake"] as? Bool { UIApplication.shared.isIdleTimerDisabled = awake }
        if msg["changeAddress"] as? Bool == true { showSetup() }
        if msg["openSettings"] as? Bool == true { showAppSettings() }
        // The PC said who it is: name it in the computer list
        if let info = msg["pcInfo"] as? [String: Any] {
            Store.updateCurrent(name: info["name"] as? String ?? "", os: info["os"] as? String ?? "")
        }
    }
}

// MARK: - Navigation (errors, outside links)

extension MainViewController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        let sameSite = url.host == Store.url?.host
        let isWeb = url.scheme == "http" || url.scheme == "https"
        // Links to other sites (YouTube, articles…) and tel:/mailto: open outside the app
        if (!sameSite && isWeb && action.navigationType == .linkActivated) || (!isWeb && url.scheme != "about" && url.scheme != "blob" && url.scheme != "data") {
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        showOffline(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        showOffline(error)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        offlineView.isHidden = true
    }

    // iOS killed the page in the background (low memory) → bring it back
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { reload() }
}

// MARK: - Microphone, camera, pop-ups, new windows

extension MainViewController: WKUIDelegate {
    // Violet's own page may use the mic/camera without asking every time
    // (iOS still asks once for the app as a whole).
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(origin.host == Store.url?.host ? .grant : .prompt)
    }

    // target="_blank" links → Safari
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { UIApplication.shared.open(url) }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(a, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(a, animated: true)
    }
}

/// Avoids a retain cycle between WKUserContentController and the view controller.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: MainViewController?
    init(_ target: MainViewController) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.handle(message.body)
    }
}
