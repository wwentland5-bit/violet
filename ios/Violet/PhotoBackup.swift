// Phone photo backup: copies new photos and videos to the connected
// computer (Pictures/Violet Phone Backup there) over home Wi-Fi.
// Runs when Violet is opened (iOS doesn't let apps upload photos freely
// in the background), and keeps going a little after you switch away.
// Each photo is sent once: the computer remembers each photo's id.
import Foundation
import Photos
import Network
import UIKit

final class PhotoBackup {
    static let shared = PhotoBackup()
    /// Progress to the web page (set by MainViewController)
    var report: (([String: Any]) -> Void)?
    private let monitor = NWPathMonitor()
    private var onWiFi = false
    private var running = false
    private let defaults = UserDefaults.standard

    private init() {
        monitor.pathUpdateHandler = { [weak self] path in
            self?.onWiFi = path.status == .satisfied && path.usesInterfaceType(.wifi) && !path.isExpensive
        }
        monitor.start(queue: DispatchQueue(label: "violet.photos.net"))
    }

    var enabled: Bool { defaults.bool(forKey: "photoBackup.on") }

    /// From the page: {on: Bool, sinceDays: Int} or {now: true}
    func handle(_ msg: [String: Any]) {
        if let on = msg["on"] as? Bool {
            defaults.set(on, forKey: "photoBackup.on")
            if on && defaults.object(forKey: "photoBackup.since") == nil {
                let days = (msg["sinceDays"] as? Int) ?? 30
                defaults.set(Date().addingTimeInterval(-Double(days) * 86400).timeIntervalSince1970, forKey: "photoBackup.since")
            }
        }
        if enabled { run() }
    }

    func runIfEnabled() {
        guard enabled else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { self.run() }
    }

    private func send(_ info: [String: Any]) { DispatchQueue.main.async { self.report?(info) } }

    func run() {
        let status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        if status == .notDetermined {
            PHPhotoLibrary.requestAuthorization(for: .readWrite) { _ in self.run() }
            return
        }
        guard status == .authorized || status == .limited else { send(["state": "denied"]); return }
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 0.5) { self.work() }
    }

    private func work() {
        guard !running else { return }
        guard onWiFi else { send(["state": "cellular"]); return }
        guard let base = Store.url, let host = base.host, let token = TokenStore.load(host: host) else {
            send(["state": "error", "error": "Open your computer in Violet once first."]); return
        }
        running = true
        var bg: UIBackgroundTaskIdentifier = .invalid
        DispatchQueue.main.sync { bg = UIApplication.shared.beginBackgroundTask(withName: "Violet photo backup") { UIApplication.shared.endBackgroundTask(bg) } }
        defer {
            running = false
            DispatchQueue.main.async { if bg != .invalid { UIApplication.shared.endBackgroundTask(bg) } }
        }
        let since = Date(timeIntervalSince1970: defaults.double(forKey: "photoBackup.since"))
        let options = PHFetchOptions()
        options.predicate = NSPredicate(format: "creationDate >= %@", since as NSDate)
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: true)]
        let assets = PHAsset.fetchAssets(with: options)
        let total = assets.count
        var done = 0
        send(["state": "running", "done": 0, "total": total])
        for i in 0..<total {
            guard onWiFi else { send(["state": "cellular", "done": done, "total": total]); return }
            let asset = assets.object(at: i)
            if let err = upload(asset, base: base, token: token) {
                send(["state": "error", "error": err, "done": done, "total": total]); return
            }
            done += 1
            if let created = asset.creationDate { defaults.set(created.timeIntervalSince1970, forKey: "photoBackup.since") }
            if done % 3 == 0 || done == total { send(["state": "running", "done": done, "total": total]) }
        }
        send(["state": "done", "done": done, "total": total])
    }

    /// Send one photo/video. Returns an error message, or nil when it worked (or was already there).
    private func upload(_ asset: PHAsset, base: URL, token: String) -> String? {
        let id = asset.localIdentifier
        let created = Int((asset.creationDate ?? Date()).timeIntervalSince1970 * 1000)
        // Already on the computer? (cheap check, no file sent)
        if let have = request(base: base, token: token, query: ["check": "1", "id": id], file: nil)?["have"] as? Bool, have { return nil }
        let resources = PHAssetResource.assetResources(for: asset)
        let wanted: [PHAssetResourceType] = asset.mediaType == .video ? [.fullSizeVideo, .video] : [.fullSizePhoto, .photo]
        guard let res = wanted.lazy.compactMap({ t in resources.first(where: { $0.type == t }) }).first ?? resources.first else { return nil }
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "-" + res.originalFilename)
        defer { try? FileManager.default.removeItem(at: tmp) }
        let opts = PHAssetResourceRequestOptions()
        opts.isNetworkAccessAllowed = true          // photos kept in iCloud get downloaded first
        let sem = DispatchSemaphore(value: 0)
        var writeError: Error?
        PHAssetResourceManager.default().writeData(for: res, toFile: tmp, options: opts) { err in writeError = err; sem.signal() }
        sem.wait()
        if writeError != nil { return nil }         // skip a photo iOS can't give us, don't stop the backup
        guard let reply = request(base: base, token: token, query: ["id": id, "name": res.originalFilename, "date": String(created)], file: tmp) else {
            return "Can't reach your computer right now."
        }
        if let err = reply["error"] as? String { return err }
        return nil
    }

    /// POST to /api/photos/upload and wait for the answer (we're on a background queue)
    private func request(base: URL, token: String, query: [String: String], file: URL?) -> [String: Any]? {
        var comps = URLComponents(url: base.appendingPathComponent("api/photos/upload"), resolvingAgainstBaseURL: false)
        comps?.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        guard let url = comps?.url else { return nil }
        var req = URLRequest(url: url, timeoutInterval: file == nil ? 15 : 900)
        req.httpMethod = "POST"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let sem = DispatchSemaphore(value: 0)
        var out: [String: Any]?
        let finish: (Data?, URLResponse?, Error?) -> Void = { data, resp, err in
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            if err == nil, let data, let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                out = code == 401 ? ["error": "Open Violet once to reconnect to your computer."] : j
            }
            sem.signal()
        }
        if let file { URLSession.shared.uploadTask(with: req, fromFile: file, completionHandler: finish).resume() }
        else { URLSession.shared.uploadTask(with: req, from: Data(), completionHandler: finish).resume() }
        sem.wait()
        return out
    }
}
