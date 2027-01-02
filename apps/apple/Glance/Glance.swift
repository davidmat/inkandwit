import Foundation

/// What the widgets show (decision 1582): a few titles and numbers the app writes into the App Group
/// each time they changed. A widget reads nothing else of the library and asks the API for nothing.
nonisolated struct Glance: Codable, Equatable, Sendable {
    struct Text: Codable, Equatable, Sendable, Identifiable {
        var id: String
        var title: String
        var site: String
        /// How long it takes to read, where that says something.
        var minutes: Int?

        /// "8 min · example.com"
        var line: String {
            [minutes.map { String(localized: "\($0) min") }, site].compactMap { $0 }.joined(separator: " · ")
        }
    }

    /// Up next, or the newest of Reading where nothing was picked: three at most.
    var next: [Text]
    /// How many items are on Reading.
    var unread: Int
    /// The newest card on the Bulletin, and how many were not seen yet.
    var card: String?
    var fresh: Int

    /// As the app says it of a number in every list.
    static func short(_ count: Int) -> String { count > 999 ? "999+" : "\(count)" }
    /// The number goes in as a number, since its noun changes with it in many languages.
    static func unread(_ count: Int) -> String {
        count > 999 ? String(localized: "999+ unread") : String(localized: "\(count) unread")
    }
    static func fresh(_ count: Int) -> String {
        count > 999 ? String(localized: "999+ new") : String(localized: "\(count) new")
    }
}

/// Where the app leaves it. It can be read while the phone is locked, once it was unlocked after it
/// was started: whether it is shown then is the member's choice in the iPhone's settings.
nonisolated struct GlanceFile: Sendable {
    let url: URL

    static var shared: GlanceFile? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: AppEnvironment.group)
            .map { GlanceFile(url: $0.appending(path: "glance.json")) }
    }

    /// Nil when nobody is signed in.
    func read() -> Glance? {
        (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(Glance.self, from: $0) }
    }

    func write(_ glance: Glance) throws {
        try JSONEncoder().encode(glance).write(
            to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func delete() { try? FileManager.default.removeItem(at: url) }
}

/// What a widget opens when it is pressed. The app takes these as it takes any link to the library.
nonisolated enum GlanceLink {
    static func text(_ id: String) -> URL {
        AppEnvironment.web.appending(path: "items").appending(component: id)
    }
    static var bulletin: URL { AppEnvironment.web.appending(path: "bulletin") }
    /// Reading, which has no address in the web app that leads to it alone.
    static var reading: URL? { URL(string: "\(AppEnvironment.scheme)://reading") }
}
