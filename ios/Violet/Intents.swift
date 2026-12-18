// Violet for iPhone — Siri, Shortcuts and the Action button (App Intents).
//
//  • "Talk to Violet"        opens Violet and starts talking (Offline Violet when no computer)
//  • "Ask Violet"            answers right in Siri with the on-device AI, works anywhere
//                            (timers, reminders and notes work too)
//  • "Send to my computer"   gives a message to your computer's Violet, or saves it
//                            until you're connected
// Action button: Settings → Action Button → Shortcut → Violet → pick one.
import AppIntents
import Foundation

/// What the app should do when an intent opened it (read by MainViewController).
enum IntentRouter {
    enum Action { case talk, send(String) }
    static var pending: Action?
    static let notice = Notification.Name("VioletIntentPending")
    static func request(_ a: Action) {
        pending = a
        NotificationCenter.default.post(name: notice, object: nil)
    }
}

struct TalkToVioletIntent: AppIntent {
    static var title: LocalizedStringResource = "Talk to Violet"
    static var description = IntentDescription("Opens Violet and starts listening. Uses Offline Violet when no computer is connected.")
    static var openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        IntentRouter.request(.talk)
        return .result()
    }
}

struct AskVioletIntent: AppIntent {
    static var title: LocalizedStringResource = "Ask Violet"
    static var description = IntentDescription("Ask Violet anything. Answers on your iPhone with Apple's on-device AI, even without a computer or internet.")
    static var openAppWhenRun: Bool = false

    @Parameter(title: "Question", requestValueDialog: "What do you want to ask Violet?")
    var question: String

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let reply: String = await withCheckedContinuation { cont in
            DispatchQueue.main.async { OfflineBrain.reply(to: question) { cont.resume(returning: $0) } }
        }
        let (text, did) = await MainActor.run { OfflineTools.shared.run(reply) }
        // Keep it in the Offline Violet chat too
        await MainActor.run {
            var m = OfflineStore.messages
            m.append(OfflineMessage(role: "user", text: question, at: Date()))
            m.append(OfflineMessage(role: "assistant", text: ([text] + did).filter { !$0.isEmpty }.joined(separator: "\n\n"), at: Date()))
            OfflineStore.messages = m
        }
        let spoken = [text.isEmpty ? "Done." : text, did.joined(separator: ". ")].filter { !$0.isEmpty }.joined(separator: " ")
        return .result(dialog: IntentDialog(stringLiteral: spoken))
    }
}

struct SendToComputerIntent: AppIntent {
    static var title: LocalizedStringResource = "Send to my computer"
    static var description = IntentDescription("Gives a message to Violet on your computer. If it can't be reached, it's saved and sent when you connect.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Message", requestValueDialog: "What should Violet do on your computer?")
    var message: String

    @MainActor
    func perform() async throws -> some IntentResult {
        IntentRouter.request(.send(message))
        return .result()
    }
}

struct VioletShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: TalkToVioletIntent(),
                    phrases: ["Talk to \(.applicationName)", "Hey \(.applicationName)", "Start \(.applicationName)"],
                    shortTitle: "Talk to Violet", systemImageName: "waveform")
        AppShortcut(intent: AskVioletIntent(),
                    phrases: ["Ask \(.applicationName)", "Ask \(.applicationName) a question"],
                    shortTitle: "Ask Violet", systemImageName: "sparkles")
        AppShortcut(intent: SendToComputerIntent(),
                    phrases: ["Send to my computer with \(.applicationName)", "Tell my computer with \(.applicationName)"],
                    shortTitle: "Send to my computer", systemImageName: "desktopcomputer")
    }
}
