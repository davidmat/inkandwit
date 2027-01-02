import Foundation

/// What an item's details and sharing it with the admin ask of the API.
extension API {
    func links(of item: String) async throws -> LinkList {
        try await send("GET", ["items", item, "links"])
    }

    func mark(link id: String, dismissed: Bool) async throws {
        try await run("PATCH", ["links", id], body: ["dismissed": dismissed])
    }

    func report(of item: String) async throws -> ItemReportState {
        try await send("GET", ["items", item, "report"])
    }

    func report(_ item: String, _ note: String) async throws -> ItemReportState {
        try await send("POST", ["items", item, "report"], body: ["note": note])
    }

    func endReport(of item: String) async throws {
        try await run("DELETE", ["items", item, "report"])
    }
}

/// What the Librarian made of an item: its summary, its Topics, its tags and what it is connected
/// to. All of it is shown as it was last read until the API answers, or when it cannot be reached.
@Observable
final class DetailsModel {
    let id: String
    private let library: Library
    private(set) var enrichment: ItemEnrichment?
    private(set) var links: [ItemLink]
    /// Knows which page of the Encyclopedia a Topic is.
    private var index: EncyclopediaIndex?

    init(id: String, library: Library) {
        self.id = id
        self.library = library
        enrichment = library.kept.enrichment(id)
        links = library.kept.last("links:\(id)", as: LinkList.self)?.links ?? []
        index = library.kept.last("encyclopedia", as: EncyclopediaIndex.self)
    }

    func load() async {
        async let read: Void = readLinks()
        enrichment = await library.enrichment(id)
        // A Topic that is newer than the index has its page in the next one.
        if enrichment?.topics.contains(where: { page(of: $0) == nil }) == true {
            index =
                (try? await library.read("encyclopedia") { try await library.api.encyclopedia() }) ?? index
        }
        await read
    }

    private func readLinks() async {
        let found = try? await library.read("links:\(id)") { try await library.api.links(of: id) }
        if let found { links = found.links }
    }

    /// The page a Topic is; none while it has none.
    func page(of topic: Topic) -> String? {
        index?.topics.first { $0.page.topicId == topic.id }?.page.id
    }

    /// Says that two things have nothing to do with each other, which only the API can take.
    func dismiss(_ link: ItemLink) async throws {
        do {
            try await library.api.mark(link: link.id, dismissed: true)
        } catch let failure as Failure where failure.status == 404 {
            // It is gone already.
        }
        keep(links.filter { $0.id != link.id })
    }

    /// Brings back one that was dismissed, where it was.
    func bringBack(_ link: ItemLink, at place: Int) async throws {
        try await library.api.mark(link: link.id, dismissed: false)
        guard !links.contains(where: { $0.id == link.id }) else { return }
        var now = links
        now.insert(link, at: min(place, now.count))
        keep(now)
    }

    private func keep(_ now: [ItemLink]) {
        links = now
        // Signed out meanwhile, the phone keeps nothing of this library.
        if library.me != nil { try? library.kept.keep(LinkList(links: now), as: "links:\(id)") }
    }
}

extension ItemLink {
    /// What the item is connected to.
    func other(than item: String) -> LinkEnd { source.itemId == item ? target : source }

    /// How, as it is read from the item.
    func words(from item: String) -> String {
        switch relation.key {
        case "links_to":
            source.itemId == item ? String(localized: "links to") : String(localized: "linked from")
        default: heard(relation.name)
        }
    }

    /// The passages that show it.
    var passages: [String] { [evidence.source, evidence.target].filter { !$0.isEmpty } }
}

/// Whether an item is shared with the admin, who sees nothing else of a library (decision 763). It
/// is asked beside the text and never in its way: without an answer the item counts as not shared.
@Observable
final class Sharing {
    /// The most the API takes of what is wrong (`REPORT_NOTE_MAX` in packages/schema), as it counts.
    static let noteLimit = 500

    let item: String
    private let api: API
    private(set) var report: ItemReport?
    /// Goes up with each thing the member did: an older answer then says nothing any more.
    private var turn = 0

    init(item: String, api: API) {
        self.item = item
        self.api = api
    }

    func load() async {
        let mine = turn
        guard let found = try? await api.report(of: item), mine == turn else { return }
        report = found.report
    }

    func share(_ note: String) async throws {
        let made = try await api.report(item, note.trimmed)
        turn += 1
        report = made.report
    }

    func stop() async throws {
        try await api.endReport(of: item)
        turn += 1
        report = nil
    }

    /// As much of a note as is taken.
    static func fitting(_ note: String) -> String {
        var fitting = String(note.prefix(noteLimit))
        while fitting.utf16.count > noteLimit { fitting.removeLast() }
        return fitting
    }
}
