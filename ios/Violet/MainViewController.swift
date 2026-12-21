// Violet for iPhone — the main screen.
// Three states:
//   1. Setup: type your PC's Violet address (first launch, or "Change address").
//   2. Web: Violet's phone app in a full-screen web view.
//   3. Your computers: the list (from ⚙, or when the open computer can't be reached).
import UIKit
import UserNotifications
import WebKit
import AVFoundation

final class MainViewController: UIViewController {
    private var webView: WKWebView!
    private let setupView = SetupView()
    private let computersView = ComputersView()
    private let offlineView = OfflineView()
    private let notConnected = NotConnectedBar()
    private var backTimer: Timer?
    private var loadedURL: URL?

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background
        buildWebView()

        for v in [setupView, computersView, offlineView] as [UIView] {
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
        // "Not connected" bar: floats at the top while the open computer can't be reached
        notConnected.translatesAutoresizingMaskIntoConstraints = false
        notConnected.isHidden = true
        view.addSubview(notConnected)
        NSLayoutConstraint.activate([
            notConnected.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 10),
            notConnected.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -10),
            notConnected.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 6)
        ])
        notConnected.onRetry = { [weak self] in self?.reload() }
        notConnected.onOffline = { [weak self] in self?.showOfflineViolet() }
        offlineView.onComputers = { [weak self] in self?.leaveOffline() }
        offlineView.onSettings = { [weak self] in self?.showOfflineSettings() }
        computersView.onOffline = { [weak self] in self?.showOfflineViolet() }
        setupView.onOffline = { [weak self] in self?.showOfflineViolet() }

        setupView.onConnect = { [weak self] url in self?.connect(to: url) }
        setupView.onCancel = { [weak self] in self?.reload() }
        computersView.presenter = self
        computersView.onOpen = { [weak self] c in
            guard let u = URL(string: c.url) else { return }
            Store.url = u
            self?.load(u)
        }
        computersView.onAdd = { [weak self] in self?.showSetup(adding: true) }
        computersView.onClose = { [weak self] in self?.hideComputers() }
        computersView.onCheckUpdates = { [weak self] in
            guard let self else { return }
            Updater.check(from: self, force: true)
        }

        // Talking to Violet + hearing replies: play through the speaker, mix politely.
        try? AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .default,
                                                         options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP])

        // Address changed in the iOS Settings app while we were in the background
        // Siri / Shortcuts / Action button asked for something
        NotificationCenter.default.addObserver(self, selector: #selector(handleIntent), name: IntentRouter.notice, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(appWentAway),
                                               name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(appBecameActive),
                                               name: UIApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(appWillResign),
                                               name: UIApplication.willResignActiveNotification, object: nil)

        if let url = Store.url { load(url) } else { showSetup() }
        lockIfNeeded(force: true)
        if IntentRouter.pending != nil { DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.handleIntent() } }
        // Get the newest phone screens; the very first copy is shown right away
        let hadCopy = PhoneUI.cached != nil
        PhoneUI.refresh(force: !hadCopy) { [weak self] v in if v != nil, !hadCopy, self?.setupView.isHidden == true { self?.reload() } }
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
        bridge.addUserScript(WKUserScript(source: "window.VioletNative = { version: '\(Updater.currentVersion)', platform: 'ios', auth: true, offline: true };",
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

    /// Open a computer. Uses the newest phone screens from GitHub (PhoneUI) on top of
    /// that computer, unless the computer's own Violet is newer or there's no copy yet.
    private func load(_ url: URL, pair: String? = nil) {
        loadedURL = url
        setupView.isHidden = true
        hideComputers()
        if !offlineView.isHidden { backTimer?.invalidate(); offlineView.stop(); offlineView.isHidden = true }
        notConnected.isHidden = true
        webView.isHidden = false
        var c = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        if let pair, pair.count == 6 { c.queryItems = [URLQueryItem(name: "pair", value: pair)] }
        let target = c.url ?? url
        let fromComputer = { [weak self] in
            self?.usingBundle = false
            self?.webView.load(URLRequest(url: target, cachePolicy: pair == nil ? .reloadRevalidatingCacheData : .reloadIgnoringLocalCacheData, timeoutInterval: 15))
        }
        guard let ui = PhoneUI.cached else { fromComputer(); return }
        // Fast start: show the saved phone screens RIGHT AWAY (they show your last chat and
        // connect by themselves). Before, the app waited up to 8 s for a network check first.
        usingBundle = true
        webView.loadHTMLString(ui.html, baseURL: target)   // counts as the computer's own page
        // Meanwhile, in the background: does this computer have even newer screens?
        Probe.info(url) { [weak self] s in
            guard let self, self.loadedURL == url, s.state != .offline, !s.version.isEmpty else { return }
            Store.update(url: url.absoluteString, name: s.name, os: s.os, version: s.version)
            if versionIsNewer(s.version, than: ui.version) { fromComputer() }
        }
    }
    private var usingBundle = false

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
        var info = "Connected to \(current?.label ?? Store.url?.host ?? "nothing yet")"
        if let v = current?.version, !v.isEmpty { info += " · Violet \(v)" }
        info += usingBundle ? "\nPhone screens: \(PhoneUI.cached?.version ?? "?") (newest, from GitHub)" : "\nPhone screens: from the computer"

        let sheet = UIAlertController(title: "Violet app \(Updater.currentVersion)", message: info, preferredStyle: .actionSheet)
        sheet.addAction(UIAlertAction(title: "Your computers (\(Store.computers.count))", style: .default) { [weak self] _ in self?.showComputers() })
        sheet.addAction(UIAlertAction(title: "Add a computer", style: .default) { [weak self] _ in self?.showSetup(adding: true) })
        sheet.addAction(UIAlertAction(title: "Offline Violet (no computer)", style: .default) { [weak self] _ in self?.showOfflineViolet() })
        sheet.addAction(UIAlertAction(title: "Security (\(Security.methodName))", style: .default) { [weak self] _ in self?.showSecurity() })
        sheet.addAction(UIAlertAction(title: "Check for updates", style: .default) { [weak self] _ in
            guard let self else { return }
            Updater.check(from: self, force: true)
            PhoneUI.refresh(force: true) { v in if v != nil { self.reload() } }   // newer phone screens → show them now
        })
        sheet.addAction(UIAlertAction(title: "Reload", style: .default) { [weak self] _ in self?.reload() })
        sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        if let pop = sheet.popoverPresentationController {   // iPad
            pop.sourceView = view
            pop.sourceRect = CGRect(x: view.bounds.maxX - 60, y: view.safeAreaInsets.top + 30, width: 1, height: 1)
        }
        present(sheet, animated: true)
    }

    /// violet://connect?host=desktop-1gf5zqe.tail2f8439.ts.net&code=123456
    /// Saves the address and opens the phone app with the pairing code, which pairs by itself.
    func handleConnectLink(_ link: URL) {
        // Widget links: violet://talk and violet://offline
        if link.host == "talk" { loadViewIfNeeded(); IntentRouter.request(.talk); return }
        if link.host == "offline" { loadViewIfNeeded(); showOfflineViolet(); return }
        let items = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let value = { (name: String) in items.first(where: { $0.name == name })?.value ?? "" }
        guard let base = Store.normalized(value("host")) else { return }
        let code = value("code").filter(\.isNumber)
        Store.url = base
        loadViewIfNeeded()
        load(base, pair: code)
        UINotificationFeedbackGenerator().notificationOccurred(.success)
    }

    // MARK: - Offline Violet

    private func showOfflineViolet() {
        notConnected.isHidden = true
        offlineView.isHidden = false
        view.bringSubviewToFront(offlineView)
        offlineView.computerBack = false
        offlineView.start()
        // Keep checking: when the computer answers again, say so
        backTimer?.invalidate()
        backTimer = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { [weak self] _ in self?.checkBack() }
        checkBack()
    }

    /// Settings that work with no computer (Offline Violet's ⚙)
    private func showOfflineSettings() {
        let brain = OfflineBrain.status
        let timers = OfflineStore.timers.count
        let sheet = UIAlertController(title: "Settings", message: "Violet app \(Updater.currentVersion) · Offline\nBrain: \(brain.label). \(brain.why)", preferredStyle: .actionSheet)
        sheet.addAction(UIAlertAction(title: "Read replies aloud: \(OfflineStore.speak ? "On" : "Off")", style: .default) { [weak self] _ in
            OfflineStore.speak.toggle(); self?.offlineView.refresh()
        })
        sheet.addAction(UIAlertAction(title: "Notes (\(OfflineStore.notes.count))", style: .default) { [weak self] _ in self?.offlineView.showNotes() })
        sheet.addAction(UIAlertAction(title: "Saved for your computer (\(OfflineStore.queue.count))", style: .default) { [weak self] _ in self?.offlineView.showQueue() })
        sheet.addAction(UIAlertAction(title: timers > 0 ? "Cancel timers and reminders (\(timers) running)" : "Cancel timers and reminders", style: .destructive) { [weak self] _ in self?.cancelOfflineAlerts() })
        sheet.addAction(UIAlertAction(title: "Clear offline chat", style: .destructive) { [weak self] _ in
            let a = UIAlertController(title: "Clear the offline chat?", message: "Notes and things saved for your computer stay.", preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "Cancel", style: .cancel))
            a.addAction(UIAlertAction(title: "Clear", style: .destructive) { _ in self?.offlineView.clearChat() })
            self?.present(a, animated: true)
        })
        if !brain.ok {
            sheet.addAction(UIAlertAction(title: "Turn on Apple Intelligence…", style: .default) { _ in
                if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
            })
        }
        sheet.addAction(UIAlertAction(title: "Notifications…", style: .default) { _ in
            if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
        })
        sheet.addAction(UIAlertAction(title: "Security (\(Security.methodName))", style: .default) { [weak self] _ in self?.showSecurity() })
        sheet.addAction(UIAlertAction(title: "Your computers (\(Store.computers.count))", style: .default) { [weak self] _ in self?.leaveOffline() })
        sheet.addAction(UIAlertAction(title: "Add a computer", style: .default) { [weak self] _ in
            self?.backTimer?.invalidate(); self?.offlineView.stop(); self?.offlineView.isHidden = true; self?.showSetup(adding: true)
        })
        sheet.addAction(UIAlertAction(title: "Check for updates", style: .default) { [weak self] _ in
            guard let self else { return }
            Updater.check(from: self, force: true)
        })
        sheet.addAction(UIAlertAction(title: "Done", style: .cancel))
        if let pop = sheet.popoverPresentationController {   // iPad
            pop.sourceView = view
            pop.sourceRect = CGRect(x: view.bounds.maxX - 90, y: view.safeAreaInsets.top + 30, width: 1, height: 1)
        }
        present(sheet, animated: true)
    }

    /// Cancels every timer and reminder Offline Violet set
    private func cancelOfflineAlerts() {
        let center = UNUserNotificationCenter.current()
        center.getPendingNotificationRequests { reqs in
            let ids = reqs.map(\.identifier).filter { $0.hasPrefix("timer-") || $0.hasPrefix("remind-") }
            center.removePendingNotificationRequests(withIdentifiers: ids)
            DispatchQueue.main.async {
                OfflineStore.timers = []
                WidgetSync.update()
                self.offlineView.refresh()
                let a = UIAlertController(title: ids.isEmpty ? "Nothing was running" : "Cancelled \(ids.count) timer\(ids.count == 1 ? "" : "s") and reminder\(ids.count == 1 ? "" : "s")", message: nil, preferredStyle: .alert)
                a.addAction(UIAlertAction(title: "OK", style: .default))
                self.present(a, animated: true)
            }
        }
    }

    private func checkBack() {
        guard !offlineView.isHidden, let u = Store.url else { return }
        Probe.info(u) { [weak self] st in self?.offlineView.computerBack = st.state == .online }
    }

    private func leaveOffline() {
        backTimer?.invalidate(); backTimer = nil
        offlineView.stop()
        offlineView.isHidden = true
        if Store.computers.isEmpty { showSetup() } else { showComputers() }
    }

    /// The connected page says it can (or can't) reach the computer
    private func connectionChanged(_ ok: Bool) {
        pageConnected = ok
        if ok {
            notConnected.isHidden = true
            syncOfflineNotes()
            offerQueue()
        } else if offlineView.isHidden && computersView.isHidden && setupView.isHidden {
            notConnected.set("Not connected to \(Store.current?.display ?? "your computer")")
            notConnected.isHidden = false
            view.bringSubviewToFront(notConnected)
        }
    }

    // MARK: - Siri / Shortcuts / Action button

    private var pageConnected = false
    @objc private func handleIntent() {
        guard let action = IntentRouter.pending else { return }
        // Wait until the window is up (the intent can arrive while the app is launching)
        guard view.window != nil else { DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in self?.handleIntent() }; return }
        IntentRouter.pending = nil
        switch action {
        case .talk:
            if pageConnected && offlineView.isHidden {
                webView.evaluateJavaScript("window.VioletApp && window.VioletApp.toggleTalk && window.VioletApp.toggleTalk()")
            } else { showOfflineViolet() }
        case .send(let text):
            guard pageConnected else {
                var q = OfflineStore.queue; q.append(text); OfflineStore.queue = q
                showOfflineViolet()
                let a = UIAlertController(title: "Saved for your computer", message: "Your computer isn't connected, so I'll send \"\(text)\" when it is.", preferredStyle: .alert)
                a.addAction(UIAlertAction(title: "OK", style: .default))
                present(a, animated: true)
                return
            }
            webView.callAsyncJavaScript("if (window.VioletApp && window.VioletApp.sendText) { window.VioletApp.sendText(t); return true } return false",
                                        arguments: ["t": text], in: nil, in: .page) { _ in }
        }
    }

    /// Notes and reminders made in Offline Violet → the computer's memory (quietly)
    private var syncing = false
    private func syncOfflineNotes() {
        let items = OfflineStore.unsynced
        guard !items.isEmpty, !syncing else { return }
        syncing = true
        let started = Date()
        webView.callAsyncJavaScript("return window.VioletApp && window.VioletApp.syncNotes ? await window.VioletApp.syncNotes(items) : -1",
                                    arguments: ["items": items], in: nil, in: .page) { [weak self] result in
            self?.syncing = false
            if case .success(let v) = result, let n = v as? Int, n >= 0 {
                OfflineStore.syncedAt = started
                if n > 0 { UINotificationFeedbackGenerator().notificationOccurred(.success) }
            }
        }
    }

    /// Things saved while offline → send them now?
    private var queueAsked = false
    private func offerQueue() {
        let q = OfflineStore.queue
        guard !q.isEmpty, !queueAsked else { return }
        queueAsked = true
        let a = UIAlertController(title: "Send \(q.count) saved item\(q.count == 1 ? "" : "s") to \(Store.current?.display ?? "your computer")?",
                                  message: q.prefix(5).map { "• " + $0 }.joined(separator: "\n"), preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Later", style: .cancel) { [weak self] _ in self?.queueAsked = false })
        a.addAction(UIAlertAction(title: "Send", style: .default) { [weak self] _ in
            guard let data = try? JSONSerialization.data(withJSONObject: q), let json = String(data: data, encoding: .utf8) else { return }
            self?.webView.evaluateJavaScript("window.VioletApp && window.VioletApp.sendQueued ? (window.VioletApp.sendQueued(\(json)), true) : false") { result, _ in
                if (result as? Bool) == true { OfflineStore.queue = []; UINotificationFeedbackGenerator().notificationOccurred(.success) }
                self?.queueAsked = false
            }
        })
        present(a, animated: true)
    }

    private func showSetup(adding: Bool = false) {
        UIApplication.shared.isIdleTimerDisabled = false
        setupView.prefill(adding ? nil : Store.url, canCancel: Store.url != nil)
        setupView.isHidden = false
        hideComputers()
        view.bringSubviewToFront(setupView)
    }

    /// Can't reach the open computer → your computers, waiting for it to come back.
    private func showOffline(_ error: Error) {
        UIApplication.shared.isIdleTimerDisabled = false
        computersView.isHidden = false
        view.bringSubviewToFront(computersView)
        computersView.showOffline(Store.current, error: error)
    }

    private func showComputers() {
        computersView.isHidden = false
        view.bringSubviewToFront(computersView)
        computersView.showBrowse()
    }

    private func hideComputers() {
        computersView.stop()
        computersView.isHidden = true
    }

    // MARK: - App lock

    private var lockView: LockView?
    private var wentAway: Date?
    private var privacyCover: PrivacyCover?
    private var pendingAutoUnlock = false
    @objc private func appWentAway() { if !Security.busy { wentAway = Date() }; WidgetSync.update() }

    /// App switcher / Control Center: hide what's on screen (never for the Face ID sheet itself)
    @objc private func appWillResign() {
        guard Security.hideInSwitcher, !Security.busy, privacyCover == nil, lockView == nil else { return }
        let c = PrivacyCover(frame: view.bounds)
        c.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(c)
        privacyCover = c
    }
    private func removePrivacyCover() { privacyCover?.removeFromSuperview(); privacyCover = nil }

    /// Locks only on launch, or after Violet really was in the background long enough.
    /// Coming back from the Face ID sheet never counts (that caused the Face ID loop).
    private func lockIfNeeded(force: Bool = false) {
        guard Security.lockOnOpen, lockView == nil else { return }
        if !force {
            if Security.justAuthenticated { return }
            guard let t = wentAway, Date().timeIntervalSince(t) >= Double(Security.lockAfter) else { return }
        }
        wentAway = nil
        let v = LockView(frame: view.bounds)
        v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        v.onUnlock = { [weak self] in
            self?.wentAway = nil
            UIView.animate(withDuration: 0.25, animations: { self?.lockView?.alpha = 0 }) { _ in self?.lockView?.removeFromSuperview(); self?.lockView = nil }
        }
        view.addSubview(v)
        lockView = v
        // Ask only once the app is really on screen (asking during launch fails and can repeat)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
            if UIApplication.shared.applicationState == .active { v.autoUnlock() } else { self?.pendingAutoUnlock = true }
        }
    }

    /// ⚙ → Security
    private func showSecurity() {
        let m = Security.methodName
        let sheet = UIAlertController(title: "Security", message: "\(m) protects restart, shut down, sleep, lock, turning server mode off and controlling a computer's screen.", preferredStyle: .actionSheet)
        sheet.addAction(UIAlertAction(title: "\(m) for risky actions: \(Security.risky ? "On" : "Off")", style: .default) { _ in
            // Turning protection OFF needs Face ID too
            if Security.risky { Security.confirm("Turn off \(m) for risky actions") { ok in if ok { Security.risky = false } } }
            else { Security.risky = true }
        })
        sheet.addAction(UIAlertAction(title: "Lock Violet when it opens: \(Security.lockOnOpen ? "On" : "Off")", style: .default) { _ in
            if Security.lockOnOpen { Security.confirm("Stop locking Violet") { ok in if ok { Security.lockOnOpen = false } } }
            else { Security.confirm("Lock Violet with \(m)") { ok in if ok { Security.lockOnOpen = true } } }
        })
        if Security.lockOnOpen {
            sheet.addAction(UIAlertAction(title: "Lock again: \(Security.afterLabel(Security.lockAfter))", style: .default) { [weak self] _ in self?.pickLockAfter() })
            sheet.addAction(UIAlertAction(title: "Lock now", style: .default) { [weak self] _ in self?.lockIfNeeded(force: true) })
        }
        sheet.addAction(UIAlertAction(title: "Remember \(m) for 2 minutes: \(Security.rememberApproval ? "On" : "Off")", style: .default) { _ in
            Security.rememberApproval.toggle()
        })
        sheet.addAction(UIAlertAction(title: "Hide Violet in the app switcher: \(Security.hideInSwitcher ? "On" : "Off")", style: .default) { _ in
            Security.hideInSwitcher.toggle()
        })
        sheet.addAction(UIAlertAction(title: "Done", style: .cancel))
        if let pop = sheet.popoverPresentationController { pop.sourceView = view; pop.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1) }
        present(sheet, animated: true)
    }

    private func pickLockAfter() {
        let sheet = UIAlertController(title: "Lock Violet again", message: "How long Violet can be in the background before it asks for \(Security.methodName) again.", preferredStyle: .actionSheet)
        for secs in [0, 60, 300, 900] {
            sheet.addAction(UIAlertAction(title: Security.afterLabel(secs) + (secs == Security.lockAfter ? "  ✓" : ""), style: .default) { _ in Security.lockAfter = secs })
        }
        sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        if let pop = sheet.popoverPresentationController { pop.sourceView = view; pop.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1) }
        present(sheet, animated: true)
    }

    /// Photo backup progress → the page (Control center shows it)
    func connectPhotoReport() {
        PhotoBackup.shared.report = { [weak self] info in
            guard let data = try? JSONSerialization.data(withJSONObject: info), let json = String(data: data, encoding: .utf8) else { return }
            self?.webView.evaluateJavaScript("window.__violetPhotos && window.__violetPhotos(\(json))", completionHandler: nil)
        }
    }

    @objc private func appBecameActive() {
        removePrivacyCover()
        if pendingAutoUnlock, let v = lockView { pendingAutoUnlock = false; v.autoUnlock() }
        lockIfNeeded()
        // New photos since last time → computer (if photo backup is on, on Wi-Fi)
        connectPhotoReport()
        PhotoBackup.shared.runIfEnabled()
        // "Check for updates now" switch in iPhone Settings → Violet
        let d = UserDefaults.standard
        if d.bool(forKey: "checkUpdatesNow") { d.set(false, forKey: "checkUpdatesNow"); Updater.check(from: self, force: true) }
        else { Updater.check(from: self) }
        PhoneUI.refresh()   // at most every 3 hours; used the next time a computer opens
        // Address edited in iOS Settings → reload with the new one
        if let url = Store.url, url != loadedURL, setupView.isHidden { load(url) }
        // Back in the app with the computer list open → check them all again now
        else if !computersView.isHidden { computersView.refreshAll() }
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
        if msg["reload"] as? Bool == true { reload() }
        if let ok = msg["connection"] as? Bool { connectionChanged(ok) }
        // Face ID before a risky action (the page waits for window.__violetAuth)
        if let a = msg["auth"] as? [String: Any], let id = a["id"] as? Int {
            let answer = { [weak self] (ok: Bool) in self?.webView.evaluateJavaScript("window.__violetAuth && window.__violetAuth(\(id), \(ok))") }
            if !Security.risky { answer(true) }
            else { Security.confirm(String((a["reason"] as? String ?? "Confirm it's you").prefix(120)), reuse: true) { ok in answer(ok) } }
        }
        // Task progress for the widgets
        if let t = msg["task"] as? [String: Any] {
            var clean: [String: Any] = [:]
            for k in ["active", "ok", "words"] { if let v = t[k] as? Bool { clean[k] = v } }
            for k in ["percent", "step", "of"] { if let v = t[k] as? Int { clean[k] = max(0, min(100, v)) } else if let v = t[k] as? Double { clean[k] = max(0, min(100, Int(v))) } }
            for k in ["title", "label"] { if let v = t[k] as? String { clean[k] = String(v.prefix(80)) } }
            WidgetSync.task(clean)
        }
        if let m = msg["progressMode"] as? String { WidgetSync.progressMode(m) }
        // Chat follows your phone: tell this computer which other computers this phone uses
        if msg["askComputers"] != nil {
            let urls = Store.computers.map { $0.url }
            if let data = try? JSONSerialization.data(withJSONObject: urls), let json = String(data: data, encoding: .utf8) {
                webView.evaluateJavaScript("window.__violetComputers && window.__violetComputers(\(json))", completionHandler: nil)
            }
        }
        // The PC said who it is: name it in the computer list
        // The pairing key for this computer (for the Apple Watch app), into the Keychain
        if let tok = msg["authToken"] as? String, tok.count >= 16, tok.count <= 200, let host = webView.url?.host ?? Store.url?.host {
            TokenStore.save(tok, host: host)
        }
        // Photo backup on/off or "back up now" (Control center → Photo backup)
        if let pb = msg["photoBackup"] as? [String: Any] {
            connectPhotoReport()
            if pb["now"] as? Bool == true { PhotoBackup.shared.run() } else { PhotoBackup.shared.handle(pb) }
        }
        if let info = msg["pcInfo"] as? [String: Any] {
            Store.updateCurrent(name: info["name"] as? String ?? "", os: info["os"] as? String ?? "", version: info["version"] as? String ?? "")
        }
    }
}

// MARK: - Navigation (errors, outside links)

extension MainViewController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        let sameSite = url.host == Store.url?.host
        // A page reload would swap in the computer's own (maybe older) screens → reopen ours
        if usingBundle, sameSite, action.targetFrame?.isMainFrame == true, action.navigationType == .reload {
            decisionHandler(.cancel)
            reload()
            return
        }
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

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { }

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
