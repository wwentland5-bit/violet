// Violet for iPhone — "Your computers": every computer you've added, live.
//
// Each row shows the computer's name (rename it to anything), its OS, which
// Violet version it runs and whether it's online right now. It also lists
// Violet computers it FOUND on your Tailscale network that you haven't added.
//
// This screen also replaces the old dead-end "Can't reach your PC" page:
// when a computer is off you land here, can open any other computer, and the
// app reconnects to the missing one by itself as soon as it comes back.
import UIKit

// MARK: - Asking a computer who it is

struct ComputerStatus {
    enum State { case checking, online, offline }
    var state: State = .checking
    var name = "", os = "", version = ""
    var oldViolet = false      // answers, but too old to say its version
}

enum Probe {
    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 5
        c.timeoutIntervalForResource = 8
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: c)
    }()

    /// GET /api/info (Violet 4.18+); falls back to the app manifest for older versions.
    static func info(_ base: URL, done: @escaping (ComputerStatus) -> Void) {
        session.dataTask(with: base.appendingPathComponent("api/info")) { data, resp, _ in
            if (resp as? HTTPURLResponse)?.statusCode == 200, let data,
               let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any], j["app"] as? String == "Violet" {
                var s = ComputerStatus(state: .online)
                s.name = j["name"] as? String ?? ""
                s.os = j["os"] as? String ?? ""
                s.version = j["version"] as? String ?? ""
                DispatchQueue.main.async { done(s) }
                return
            }
            // Older Violet: no /api/info yet, but the page itself still answers
            session.dataTask(with: base.appendingPathComponent("manifest.webmanifest")) { data, resp, _ in
                let ok = (resp as? HTTPURLResponse)?.statusCode == 200 && String(data: data ?? Data(), encoding: .utf8)?.contains("Violet") == true
                var s = ComputerStatus(state: ok ? .online : .offline)
                s.oldViolet = ok
                DispatchQueue.main.async { done(s) }
            }.resume()
        }.resume()
    }

    /// Other Violet computers this one can see on your Tailscale network.
    static func peers(_ base: URL, done: @escaping ([Computer]) -> Void) {
        session.dataTask(with: base.appendingPathComponent("api/peers")) { data, resp, _ in
            var out: [Computer] = []
            if (resp as? HTTPURLResponse)?.statusCode == 200, let data,
               let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let list = j["peers"] as? [[String: Any]] {
                for p in list {
                    guard let raw = p["url"] as? String, let u = Store.normalized(raw) else { continue }
                    out.append(Computer(url: u.absoluteString, name: p["name"] as? String ?? (u.host ?? "Computer"),
                                        os: p["os"] as? String ?? "", version: p["version"] as? String))
                }
            }
            DispatchQueue.main.async { done(out) }
        }.resume()
    }
}

/// "4.17.0" > "4.9.2"
func versionIsNewer(_ a: String, than b: String) -> Bool {
    let x = a.split(separator: ".").map { Int($0.filter(\.isNumber)) ?? 0 }
    let y = b.split(separator: ".").map { Int($0.filter(\.isNumber)) ?? 0 }
    for i in 0..<max(x.count, y.count) {
        let p = i < x.count ? x[i] : 0, q = i < y.count ? y[i] : 0
        if p != q { return p > q }
    }
    return false
}

// MARK: - The screen

final class ComputersView: UIView, UITableViewDataSource, UITableViewDelegate {
    var onOpen: ((Computer) -> Void)?
    var onAdd: (() -> Void)?
    var onClose: (() -> Void)?
    var onCheckUpdates: (() -> Void)?
    weak var presenter: UIViewController?

    private let table = UITableView(frame: .zero, style: .insetGrouped)
    private let banner = UILabel()
    private let bannerBox = UIView()
    private let retryButton = UIButton(type: .system)
    private let closeButton = UIButton(type: .system)
    private var status: [String: ComputerStatus] = [:]
    private var found: [Computer] = []
    private var timer: Timer?
    private var waitingFor: String?          // offline mode: reopen this computer when it answers

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = Theme.background
        overrideUserInterfaceStyle = .dark

        let title = UILabel()
        title.text = "Your computers"
        title.font = .systemFont(ofSize: 28, weight: .bold)
        title.textColor = Theme.text

        closeButton.setTitle("Done", for: .normal)
        closeButton.titleLabel?.font = .systemFont(ofSize: 17, weight: .semibold)
        closeButton.tintColor = Theme.accent
        closeButton.addTarget(self, action: #selector(tapClose), for: .touchUpInside)

        let header = UIStackView(arrangedSubviews: [title, UIView(), closeButton])
        header.alignment = .center

        // "Can't reach X" message (offline mode only)
        banner.numberOfLines = 0
        banner.font = .systemFont(ofSize: 15)
        banner.textColor = Theme.text
        retryButton.setTitle("Try again now", for: .normal)
        retryButton.tintColor = Theme.accent
        retryButton.titleLabel?.font = .systemFont(ofSize: 16, weight: .semibold)
        retryButton.contentHorizontalAlignment = .leading
        retryButton.addTarget(self, action: #selector(tapRetry), for: .touchUpInside)
        let bannerStack = UIStackView(arrangedSubviews: [banner, retryButton])
        bannerStack.axis = .vertical
        bannerStack.spacing = 8
        bannerStack.translatesAutoresizingMaskIntoConstraints = false
        bannerBox.backgroundColor = UIColor(red: 0.30, green: 0.12, blue: 0.20, alpha: 0.55)
        bannerBox.layer.cornerRadius = 14
        bannerBox.addSubview(bannerStack)
        NSLayoutConstraint.activate([
            bannerStack.leadingAnchor.constraint(equalTo: bannerBox.leadingAnchor, constant: 14),
            bannerStack.trailingAnchor.constraint(equalTo: bannerBox.trailingAnchor, constant: -14),
            bannerStack.topAnchor.constraint(equalTo: bannerBox.topAnchor, constant: 12),
            bannerStack.bottomAnchor.constraint(equalTo: bannerBox.bottomAnchor, constant: -10)
        ])

        table.backgroundColor = .clear
        table.dataSource = self
        table.delegate = self
        table.register(UITableViewCell.self, forCellReuseIdentifier: "c")
        table.tableFooterView = footer()
        let refresh = UIRefreshControl()
        refresh.tintColor = Theme.muted
        refresh.addTarget(self, action: #selector(pulled), for: .valueChanged)
        table.refreshControl = refresh

        let top = UIStackView(arrangedSubviews: [header, bannerBox])
        top.axis = .vertical
        top.spacing = 14
        top.translatesAutoresizingMaskIntoConstraints = false
        table.translatesAutoresizingMaskIntoConstraints = false
        addSubview(top)
        addSubview(table)
        NSLayoutConstraint.activate([
            top.leadingAnchor.constraint(equalTo: readableContentGuide.leadingAnchor, constant: 4),
            top.trailingAnchor.constraint(equalTo: readableContentGuide.trailingAnchor, constant: -4),
            top.topAnchor.constraint(equalTo: safeAreaLayoutGuide.topAnchor, constant: 16),
            table.leadingAnchor.constraint(equalTo: leadingAnchor),
            table.trailingAnchor.constraint(equalTo: trailingAnchor),
            table.topAnchor.constraint(equalTo: top.bottomAnchor, constant: 4),
            table.bottomAnchor.constraint(equalTo: bottomAnchor)
        ])
    }
    required init?(coder: NSCoder) { fatalError() }

    private func footer() -> UIView {
        func make(_ t: String, _ sel: Selector) -> UIButton {
            var c = UIButton.Configuration.gray()
            c.title = t
            c.cornerStyle = .large
            c.baseBackgroundColor = Theme.surface
            c.baseForegroundColor = Theme.text
            c.contentInsets = NSDirectionalEdgeInsets(top: 13, leading: 16, bottom: 13, trailing: 16)
            let b = UIButton(configuration: c)
            b.addTarget(self, action: sel, for: .touchUpInside)
            return b
        }
        let hint = UILabel()
        hint.text = "Tap a computer to open it. Swipe left to rename or remove. Computers on your Tailscale account connect without a code."
        hint.numberOfLines = 0
        hint.font = .systemFont(ofSize: 13)
        hint.textColor = Theme.muted
        hint.textAlignment = .center
        let stack = UIStackView(arrangedSubviews: [make("Add a computer", #selector(tapAdd)), make("Check for app updates", #selector(tapUpdates)), hint])
        stack.axis = .vertical
        stack.spacing = 10
        stack.frame = CGRect(x: 0, y: 0, width: 320, height: 190)
        stack.isLayoutMarginsRelativeArrangement = true
        stack.layoutMargins = UIEdgeInsets(top: 14, left: 20, bottom: 20, right: 20)
        return stack
    }

    // MARK: Showing

    /// Browse your computers (from ⚙). The web page stays loaded underneath.
    func showBrowse() {
        waitingFor = nil
        bannerBox.isHidden = true
        closeButton.isHidden = false
        start()
    }

    /// The open computer didn't answer.
    func showOffline(_ c: Computer?, error: Error) {
        waitingFor = c?.url
        let name = c?.display ?? "your computer"
        banner.text = "Can't reach \(name). I'll reconnect by myself when it's back, or open another computer below.\n\nCheck that it's on with Violet running, and that Tailscale is on for this phone. (\(error.localizedDescription))"
        bannerBox.isHidden = false
        closeButton.isHidden = true
        start()
    }

    func stop() { timer?.invalidate(); timer = nil }

    private func start() {
        table.reloadData()
        refreshAll()
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 8, repeats: true) { [weak self] _ in self?.refreshAll() }
    }

    // MARK: Checking every computer

    @objc private func pulled() { refreshAll(); DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in self?.table.refreshControl?.endRefreshing() } }

    func refreshAll() {
        guard !isHidden else { stop(); return }
        var askedPeers = false
        for c in Store.computers {
            guard let u = URL(string: c.url) else { continue }
            if status[c.url] == nil { status[c.url] = ComputerStatus() }
            Probe.info(u) { [weak self] s in
                guard let self else { return }
                self.status[c.url] = s
                if s.state == .online { Store.update(url: c.url, name: s.name, os: s.os, version: s.version) }
                // Offline mode: it's back → open it
                if s.state == .online, self.waitingFor == c.url, !self.isHidden {
                    self.waitingFor = nil
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                    if let fresh = Store.computers.first(where: { $0.url == c.url }) { self.onOpen?(fresh) }
                    return
                }
                // The first computer that answers tells us about your other ones
                if s.state == .online, !askedPeers, !s.oldViolet {
                    askedPeers = true
                    Probe.peers(u) { [weak self] list in
                        guard let self else { return }
                        let saved = Set(Store.computers.map(\.url))
                        self.found = list.filter { !saved.contains($0.url) }
                        self.table.reloadData()
                    }
                }
                self.table.reloadData()
            }
        }
    }

    private var newestVersion: String {
        Store.computers.compactMap(\.version).filter { !$0.isEmpty }.reduce("") { versionIsNewer($1, than: $0) ? $1 : $0 }
    }

    // MARK: Table

    func numberOfSections(in tableView: UITableView) -> Int { found.isEmpty ? 1 : 2 }
    func tableView(_ t: UITableView, numberOfRowsInSection s: Int) -> Int { s == 0 ? max(Store.computers.count, 1) : found.count }
    func tableView(_ t: UITableView, titleForHeaderInSection s: Int) -> String? { s == 0 ? "Added" : "Found on your network" }

    func tableView(_ t: UITableView, cellForRowAt ip: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell(style: .subtitle, reuseIdentifier: "c")
        cell.backgroundColor = Theme.surface
        cell.textLabel?.textColor = Theme.text
        cell.textLabel?.font = .systemFont(ofSize: 17, weight: .semibold)
        cell.detailTextLabel?.textColor = Theme.muted
        cell.detailTextLabel?.numberOfLines = 2
        cell.tintColor = Theme.accent

        if ip.section == 1 {
            let c = found[ip.row]
            cell.imageView?.image = icon(for: c.os, color: .systemGreen)
            cell.textLabel?.text = c.name
            let parts: [String?] = [c.os, c.version.map { "Violet \($0)" }, "Online · tap to add"]
            cell.detailTextLabel?.text = parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
            return cell
        }
        guard !Store.computers.isEmpty else {
            cell.textLabel?.text = "No computers yet"
            cell.detailTextLabel?.text = "Tap \"Add a computer\" below."
            cell.selectionStyle = .none
            return cell
        }
        let c = Store.computers[ip.row]
        let s = status[c.url] ?? ComputerStatus()
        let color: UIColor = s.state == .online ? .systemGreen : s.state == .offline ? .systemRed : .systemGray
        cell.imageView?.image = icon(for: c.os, color: color)
        cell.textLabel?.text = c.display
        var bits: [String] = []
        if !c.os.isEmpty { bits.append(c.os) }
        if s.oldViolet { bits.append("old Violet, update it") }
        else if let v = c.version, !v.isEmpty {
            bits.append("Violet \(v)" + (versionIsNewer(newestVersion, than: v) ? " (update available)" : ""))
        }
        bits.append(s.state == .online ? "Online" : s.state == .offline ? "Offline" : "Checking…")
        if c.nickname?.isEmpty == false, c.name != c.nickname { bits.append(c.name) }
        cell.detailTextLabel?.text = bits.joined(separator: " · ")
        cell.accessoryType = c.url == Store.url?.absoluteString ? .checkmark : .none
        return cell
    }

    private func icon(for os: String, color: UIColor) -> UIImage? {
        let name = os == "macOS" ? "laptopcomputer" : os == "Linux" ? "server.rack" : "desktopcomputer"
        return UIImage(systemName: name)?.withTintColor(color, renderingMode: .alwaysOriginal)
    }

    func tableView(_ t: UITableView, didSelectRowAt ip: IndexPath) {
        t.deselectRow(at: ip, animated: true)
        UISelectionFeedbackGenerator().selectionChanged()
        if ip.section == 1 {
            let c = found[ip.row]
            Store.add(c)
            found.remove(at: ip.row)
            onOpen?(c)
            return
        }
        guard !Store.computers.isEmpty else { onAdd?(); return }
        onOpen?(Store.computers[ip.row])
    }

    func tableView(_ t: UITableView, trailingSwipeActionsConfigurationForRowAt ip: IndexPath) -> UISwipeActionsConfiguration? {
        guard ip.section == 0, !Store.computers.isEmpty else { return nil }
        let c = Store.computers[ip.row]
        let remove = UIContextualAction(style: .destructive, title: "Remove") { [weak self] _, _, done in
            self?.confirmRemove(c); done(true)
        }
        let rename = UIContextualAction(style: .normal, title: "Rename") { [weak self] _, _, done in
            self?.askRename(c); done(true)
        }
        rename.backgroundColor = Theme.accent.withAlphaComponent(0.8)
        return UISwipeActionsConfiguration(actions: [remove, rename])
    }

    private func askRename(_ c: Computer) {
        let a = UIAlertController(title: "Rename", message: "Call \(c.name) anything you like. Leave it empty to use its real name.", preferredStyle: .alert)
        a.addTextField { f in f.text = c.nickname; f.placeholder = c.name; f.autocapitalizationType = .words; f.clearButtonMode = .whileEditing }
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        a.addAction(UIAlertAction(title: "Save", style: .default) { [weak self] _ in
            Store.rename(url: c.url, to: a.textFields?.first?.text ?? "")
            self?.table.reloadData()
        })
        presenter?.present(a, animated: true)
    }

    private func confirmRemove(_ c: Computer) {
        let a = UIAlertController(title: "Remove \(c.display)?", message: "You can add it again any time.", preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        a.addAction(UIAlertAction(title: "Remove", style: .destructive) { [weak self] _ in
            let wasOpen = c.url == Store.url?.absoluteString
            _ = Store.remove(c)
            if wasOpen { self?.waitingFor = Store.url?.absoluteString }
            self?.table.reloadData()
            if Store.computers.isEmpty { self?.onAdd?() }
        })
        presenter?.present(a, animated: true)
    }

    // MARK: Buttons

    @objc private func tapClose() { stop(); onClose?() }
    @objc private func tapAdd() { onAdd?() }
    @objc private func tapUpdates() { onCheckUpdates?() }
    @objc private func tapRetry() { refreshAll() }
}
