import Foundation

/// Whether the member lets the app send what they save to the companies whose models read it (App
/// Review Guideline 5.1.2). It is asked after each sign-in, before the library is opened, and
/// lies in the App Group, because the share sheet sends things too.
struct Permission {
    /// Goes up when the list of companies changes, or what one of them gets: then it is asked again.
    static let version = 1

    private let settings: UserDefaults?

    init(settings: UserDefaults? = UserDefaults(suiteName: AppEnvironment.group)) {
        self.settings = settings
    }

    var isGiven: Bool { settings?.integer(forKey: "ai-permission") == Self.version }
    func give() { settings?.set(Self.version, forKey: "ai-permission") }
    func takeBack() { settings?.removeObject(forKey: "ai-permission") }
}

/// A company that gets something of a library, as docs/privacy-records.md lists them.
struct Company: Identifiable {
    var name: String
    var gets: String
    var id: String { name }

    static let all = [
        Company(
            name: "Anthropic",
            gets: String(
                localized:
                    "What you save, highlight and write, pictures you capture, Chat, and what the Librarian knows about you: for summaries, links, answers and drafts."
            )),
        Company(
            name: "Google",
            gets: String(
                localized:
                    "The address of a YouTube video you save, for its transcript. Its models can also sort what you save."
            )),
        Company(
            name: "Cloudflare",
            gets: String(
                localized:
                    "Your whole library, which it stores. Its models sort what you save, make it searchable and write out what recordings say."
            )),
        Company(name: "Ceramic", gets: String(localized: "The words the Librarian searches the web with.")),
        Company(
            name: "OpenAI",
            gets: String(
                localized:
                    "Nothing now. Its models can take the place of one of the others, and then get the same.")
        ),
    ]
}

/// The pages of inkandwit.app the app leads to.
enum SitePage: String, CaseIterable, Identifiable {
    case privacy, terms, support

    var id: Self { self }
    var words: String {
        switch self {
        case .privacy: String(localized: "Privacy policy")
        case .terms: String(localized: "Terms of use")
        case .support: String(localized: "Support")
        }
    }
    var address: URL { URL(string: "https://inkandwit.app/\(rawValue)")! }

    /// Where somebody without an invitation asks for one (decision 810).
    static let requestSlip = URL(string: "https://inkandwit.app/#ask")!
}
