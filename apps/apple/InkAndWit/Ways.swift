import AppIntents
import SwiftUI
import UIKit

/// The ways into the app that are not its tabs: a notification, the icon's menu, and what the system
/// offers in Spotlight, Siri, Shortcuts and on the Action button. `Info.plist` names the icon's.
nonisolated enum WayIn: String, Sendable {
    case bulletin, add, search, ask, next, copied
}

/// What was asked for from outside; the tabs go there.
@Observable
final class Doorbell {
    static let shared = Doorbell()
    var way: WayIn?
    /// What a link to the library is about, or what was pressed in the iPhone's own search.
    var place: LibraryPlace?
    /// A search that is asked for from elsewhere in the app, such as what a Topic holds.
    var search: SearchAsk?
    /// What the Librarian is asked, when Siri or a shortcut took the question.
    private(set) var question: String?

    func search(for words: String) { search = SearchAsk(words: words) }

    func ask(_ question: String) {
        self.question = question
        way = .ask
    }

    /// Takes the question, so that it is asked once.
    func takeQuestion() -> String? {
        defer { question = nil }
        return question
    }

    /// Signed out: nothing of it is for the member who comes next.
    func clear() {
        way = nil
        place = nil
        search = nil
        question = nil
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

nonisolated struct UpNextIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Up next"
    static let description = IntentDescription("Opens Reading, with what to read next on top.")
    static let supportedModes: IntentModes = .foreground

    @MainActor func perform() async throws -> some IntentResult {
        Doorbell.shared.way = .next
        return .result()
    }
}

nonisolated struct BulletinIntent: AppIntent {
    static let title: LocalizedStringResource = "Open the Bulletin"
    static let description = IntentDescription("Opens the Librarian's board of cards.")
    static let supportedModes: IntentModes = .foreground

    @MainActor func perform() async throws -> some IntentResult {
        Doorbell.shared.way = .bulletin
        return .result()
    }
}

/// Takes the question, and opens Chat with it asked (decision 1404). It and the next are not called
/// `nonisolated` as the others are: the compiler refuses that word over a property with a wrapper.
struct AskIntent: AppIntent {
    static let title: LocalizedStringResource = "Ask the Librarian"
    static let description = IntentDescription("Asks the Librarian about your library, in Chat.")
    static let supportedModes: IntentModes = .foreground

    @Parameter(
        title: "Question", inputOptions: String.IntentInputOptions(multiline: true),
        requestValueDialog: "What do you want to ask?")
    var question: String

    static var parameterSummary: some ParameterSummary { Summary("Ask the Librarian \(\.$question)") }

    @MainActor func perform() async throws -> some IntentResult {
        Doorbell.shared.ask(question)
        return .result()
    }
}

/// Saves as the share sheet does, without the app coming to the front.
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
        case .waiting: return .result(dialog: "Kept on this \(ThisDevice.name). It is saved when you open Ink & Wit.")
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
        AppShortcut(
            intent: UpNextIntent(),
            phrases: ["Open Up next in \(.applicationName)", "What is up next in \(.applicationName)"],
            shortTitle: "Up next", systemImageName: "book")
        AppShortcut(
            intent: BulletinIntent(),
            phrases: ["Open the Bulletin in \(.applicationName)", "Show my \(.applicationName) Bulletin"],
            shortTitle: "The Bulletin", systemImageName: "rectangle.stack")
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
