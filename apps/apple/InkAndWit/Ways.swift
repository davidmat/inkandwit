import AppIntents
import SwiftUI
import UIKit

/// The ways into the app that are not its tabs: a notification, the icon's menu, and what the system
/// offers in Spotlight, Siri, Shortcuts and on the Action button. `Info.plist` names the icon's.
nonisolated enum WayIn: String, Sendable {
    case bulletin, add, search, ask
}

/// What was asked for from outside; the tabs go there.
@Observable
final class Doorbell {
    static let shared = Doorbell()
    var way: WayIn?
    /// An item that was pressed in the iPhone's own search.
    var item: String?
    /// What Search is to look for.
    var words: String?

    func search(for words: String) {
        self.words = words
        way = .search
    }
}

// MARK: The system's actions

nonisolated struct AddIntent: AppIntent {
    static let title: LocalizedStringResource = "Add a link"
    static let description = IntentDescription("Opens the app where a link or a file is added.")
    static let supportedModes: IntentModes = .foreground

    @MainActor func perform() async throws -> some IntentResult {
        Doorbell.shared.way = .add
        return .result()
    }
}

nonisolated struct SearchIntent: AppIntent {
    static let title: LocalizedStringResource = "Search the library"
    static let description = IntentDescription("Opens the app's search.")
    static let supportedModes: IntentModes = .foreground

    @MainActor func perform() async throws -> some IntentResult {
        Doorbell.shared.way = .search
        return .result()
    }
}

nonisolated struct AskIntent: AppIntent {
    static let title: LocalizedStringResource = "Ask the Librarian"
    static let description = IntentDescription("Opens the chat with the Librarian.")
    static let supportedModes: IntentModes = .foreground

    @MainActor func perform() async throws -> some IntentResult {
        Doorbell.shared.way = .ask
        return .result()
    }
}

/// Saves as the share sheet does, without the app coming to the front. It is not called `nonisolated`
/// as the others are: the compiler refuses that word over a property with a wrapper.
struct SaveLinkIntent: AppIntent {
    static let title: LocalizedStringResource = "Save a link"
    static let description = IntentDescription("Saves a page, a video or a post to your library.")
    static let supportedModes: IntentModes = .background

    @Parameter(title: "Link") var link: URL

    /// Why nothing was saved, in the app's words.
    nonisolated struct Refusal: Error, CustomLocalizedStringResourceConvertible {
        var words: String
        var localizedStringResource: LocalizedStringResource { "\(words)" }
    }

    @MainActor func perform() async throws -> some IntentResult & ProvidesDialog {
        let model = ShareModel()
        await model.save(link)
        switch model.state {
        case .saved(let words): return .result(dialog: "\(words)")
        case .waiting: return .result(dialog: "Kept on this phone. It is saved when you open Ink & Wit.")
        case .refused(let words): throw Refusal(words: words)
        case .saving: throw Refusal(words: Failure.unreachable.words)
        }
    }
}

nonisolated struct InkShortcuts: AppShortcutsProvider {
    @AppShortcutsBuilder static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AddIntent(), phrases: ["Add a link to \(.applicationName)", "Add to \(.applicationName)"],
            shortTitle: "Add a link", systemImageName: "plus")
        AppShortcut(
            intent: SearchIntent(), phrases: ["Search \(.applicationName)", "Search in \(.applicationName)"],
            shortTitle: "Search", systemImageName: "magnifyingglass")
        AppShortcut(
            intent: AskIntent(),
            phrases: ["Ask \(.applicationName)", "Ask the Librarian in \(.applicationName)"],
            shortTitle: "Ask the Librarian", systemImageName: "sparkles")
    }
}

// MARK: The icon's menu

/// The system tells what was pressed in the icon's menu only to the scene.
final class SceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(
        _ scene: UIScene, willConnectTo session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) {
        if let pressed = options.shortcutItem { Self.go(pressed) }
    }

    func windowScene(
        _ scene: UIWindowScene, performActionFor pressed: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        completionHandler(Self.go(pressed))
    }

    @discardableResult private static func go(_ pressed: UIApplicationShortcutItem) -> Bool {
        guard let way = WayIn(rawValue: pressed.type) else { return false }
        Doorbell.shared.way = way
        return true
    }
}
