// Violet for iPhone - the go-between for the Apple Watch app.
//
// The watch can't run Tailscale, so it talks to this app (WatchConnectivity),
// and this app talks to your computer over its existing secure connection.
//   watch → ["ask": "…"]      → computer /api/chat → ["answer": "…"] back to the watch
//   watch → ["progress": true] → computer /api/progress → what Violet is doing
// No computer reachable? Your iPhone's on-device AI answers instead (iOS 26+).
import Foundation
import UIKit
import WatchConnectivity
import Security

/// The pairing key for each computer, kept in the Keychain (the phone screens hand it over)
enum TokenStore {
    private static func query(_ host: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "violet.token", kSecAttrAccount as String: host]
    }
    static func save(_ token: String, host: String) {
        guard !host.isEmpty, !token.isEmpty, let data = token.data(using: .utf8) else { return }
        SecItemDelete(query(host) as CFDictionary)
        var q = query(host); q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock   // works while the phone is locked in a pocket
        SecItemAdd(q as CFDictionary, nil)
    }
    static func load(host: String) -> String? {
        var q = query(host); q[kSecReturnData as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }
}

final class WatchBridge: NSObject, WCSessionDelegate {
    static let shared = WatchBridge()

    func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    // MARK: messages from the watch
    func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
        if let text = message["ask"] as? String {
            replyHandler(["ok": true])                 // answer right away; the real answer follows
            ask(String(text.prefix(1000)))
        } else if message["progress"] != nil {
            progress { replyHandler($0) }
        } else if message["status"] != nil {
            let c = Store.computers.first { $0.url == Store.url?.absoluteString }
            replyHandler(["computer": c.map { $0.nickname ?? $0.name } ?? "", "paired": token() != nil])
        } else {
            replyHandler(["error": "Unknown request"])
        }
    }
    func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        if let text = message["ask"] as? String { ask(String(text.prefix(1000))) }
    }

    private func token() -> String? { Store.url?.host.flatMap { TokenStore.load(host: $0) } }

    /// Send something to the watch: live if it's listening, otherwise queued for when it is
    private func toWatch(_ info: [String: Any]) {
        let s = WCSession.default
        guard s.activationState == .activated else { return }
        if s.isReachable { s.sendMessage(info, replyHandler: nil) { _ in s.transferUserInfo(info) } }
        else { s.transferUserInfo(info) }
    }

    private func ask(_ text: String) {
        // Keep running a little longer if the watch woke us in the background
        var bg: UIBackgroundTaskIdentifier = .invalid
        DispatchQueue.main.async { bg = UIApplication.shared.beginBackgroundTask(withName: "Violet watch") { UIApplication.shared.endBackgroundTask(bg) } }
        let finish: ([String: Any]) -> Void = { info in
            self.toWatch(info)
            DispatchQueue.main.async { if bg != .invalid { UIApplication.shared.endBackgroundTask(bg) } }
        }
        guard let base = Store.url, let tok = token() else {
            offline(text, reason: "No computer connected yet", finish: finish); return
        }
        var req = URLRequest(url: base.appendingPathComponent("api/chat"), timeoutInterval: 150)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["text": text, "source": "watch"])
        URLSession.shared.dataTask(with: req) { data, resp, err in
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            guard err == nil, code == 200, let data, let body = String(data: data, encoding: .utf8) else {
                if code == 401 { finish(["answer": "Open Violet on your iPhone once to reconnect to your computer.", "error": true]); return }
                self.offline(text, reason: "Can't reach your computer", finish: finish); return
            }
            // The computer streams lines of JSON; the last "done" line has the full answer
            var answer = "", error = ""
            for line in body.split(separator: "\n") {
                guard let d = line.data(using: .utf8), let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { continue }
                if (o["t"] as? String) == "done" { answer = o["text"] as? String ?? ""; error = o["error"] as? String ?? "" }
            }
            if answer.isEmpty && !error.isEmpty { finish(["answer": error, "error": true]) }
            else { finish(["answer": answer.isEmpty ? "Done." : answer, "from": "computer"]) }
        }.resume()
    }

    private func offline(_ text: String, reason: String, finish: @escaping ([String: Any]) -> Void) {
        DispatchQueue.main.async {
            OfflineBrain.reply(to: text) { reply in
                finish(["answer": reply, "from": "iphone", "note": "\(reason): answered on your iPhone"])
            }
        }
    }

    private func progress(_ reply: @escaping ([String: Any]) -> Void) {
        guard let base = Store.url, let tok = token() else { reply(["active": false]); return }
        var req = URLRequest(url: base.appendingPathComponent("api/progress"), timeoutInterval: 8)
        req.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization")
        URLSession.shared.dataTask(with: req) { data, _, _ in
            guard let data, let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { reply(["active": false]); return }
            var out: [String: Any] = ["active": o["active"] as? Bool ?? false]
            for k in ["title", "label"] { if let v = o[k] as? String { out[k] = String(v.prefix(80)) } }
            for k in ["percent", "step", "of"] { if let v = o[k] as? Int { out[k] = v } }
            reply(out)
        }.resume()
    }

    // MARK: required
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {}
    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { WCSession.default.activate() }
}
