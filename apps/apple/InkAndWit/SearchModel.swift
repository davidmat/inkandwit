import Foundation
import Observation

extension ItemType {
    /// Every kind of thing a library holds, in the order the web app lists them.
    static let kinds: [ItemType] = [.article, .video, .audio, .tweet, .pdf, .epub, .repo, .tool]

    /// Several of them, which is what a list narrowed to one kind holds.
    var plural: String {
        switch self {
        case .video: String(localized: "Videos")
        case .audio: String(localized: "Audio")
        case .tweet: String(localized: "Threads")
        case .pdf: String(localized: "PDFs")
        case .epub: String(localized: "EPUBs")
        case .repo: String(localized: "Repositories")
        case .tool: String(localized: "Tools")
        default: String(localized: "Articles")
        }
    }

    var symbol: String {
        switch self {
        case .video: "play.rectangle"
        case .audio: "headphones"
        case .tweet: "text.bubble"
        case .pdf: "doc.richtext"
        case .epub: "book.closed"
        case .repo: "chevron.left.forwardslash.chevron.right"
        case .tool: "wrench.and.screwdriver"
        default: "doc.text"
        }
    }
}

/// A Topic or a Collection a search is held to.
nonisolated struct SearchPlace: Codable, Hashable, Sendable {
    var id: String
    var name: String
}

/// What is looked for, and what it is narrowed to. The last ones are kept as they were asked.
nonisolated struct SearchAsk: Codable, Hashable, Sendable {
    var words = ""
    /// Only items, highlights, notes or pages.
    var kind: SearchKind?
    var type: ItemType?
    var topic: SearchPlace?
    var collection: SearchPlace?

    var typed: String { words.trimmed }
    var isNarrowed: Bool { kind != nil || type != nil || topic != nil || collection != nil }

    /// Whether there is something to find: words, or a list of items to look through without any.
    var isAsked: Bool {
        !typed.isEmpty
            || ((kind == nil || kind == .item) && (type != nil || topic != nil || collection != nil))
    }

    /// The same search with nothing left out.
    var wide: SearchAsk { SearchAsk(words: words) }

    /// The same search, however its words were typed.
    func isSame(as other: SearchAsk) -> Bool {
        var (mine, theirs) = (self, other)
        mine.words = ""
        theirs.words = ""
        return mine == theirs && typed.caseInsensitiveCompare(other.typed) == .orderedSame
    }
}

/// What stands in the search field beside the words.
enum SearchToken: Hashable, Identifiable {
    /// The member's notes alone. The row of scopes has no room for a fifth word.
    case notes
    case type(ItemType)
    case topic(SearchPlace)
    case collection(SearchPlace)

    var id: Self { self }

    var words: String {
        switch self {
        case .notes: String(localized: "Notes")
        case .type(let type): type.plural
        case .topic(let place), .collection(let place): place.name
        }
    }

    /// What it is, where its name alone does not say so.
    var sort: String? {
        switch self {
        case .notes, .type: nil
        case .topic: String(localized: "Topic")
        case .collection: String(localized: "Collection")
        }
    }

    var symbol: String {
        switch self {
        case .notes: "note.text"
        case .type(let type): type.symbol
        case .topic: "tag"
        case .collection: "folder"
        }
    }
}

extension SearchAsk {
    /// One of each sort, as the API takes them: the last one that was added counts.
    var tokens: [SearchToken] {
        get {
            [
                isOfNotes ? .notes : nil, type.map(SearchToken.type), topic.map(SearchToken.topic),
                collection.map(SearchToken.collection),
            ].compactMap { $0 }
        }
        set {
            isOfNotes = false
            (type, topic, collection) = (nil, nil, nil)
            for token in newValue { add(token) }
        }
    }

    mutating func add(_ token: SearchToken) {
        switch token {
        case .notes: kind = .note
        case .type(let type): self.type = type
        case .topic(let place): topic = place
        case .collection(let place): collection = place
        }
    }

    var isOfNotes: Bool {
        get { kind == .note }
        set {
            if newValue { kind = .note } else if isOfNotes { kind = nil }
        }
    }

    /// The scope under the field. Notes stand in the field, and All leaves what stands there alone.
    var scope: SearchKind? {
        get { isOfNotes ? nil : kind }
        set { if newValue != nil || !isOfNotes { kind = newValue } }
    }

    /// What it is narrowed to, for the line that says so.
    var narrowedTo: [String] { [scope?.plural].compactMap { $0 } + tokens.map(\.words) }
}

extension SearchKind {
    static let scopes: [SearchKind] = [.item, .highlight, .page]

    var plural: String {
        switch self {
        case .item: String(localized: "Items")
        case .highlight: String(localized: "Highlights")
        case .note: String(localized: "Notes")
        default: String(localized: "Pages")
        }
    }
}

extension API {
    func search(_ ask: SearchAsk) async throws -> SearchResponse {
        try await send(
            "GET", ["search"],
            query: [
                "q": ask.typed, "kind": ask.kind?.rawValue, "type": ask.type?.rawValue,
                "topic": ask.topic?.id, "collection": ask.collection?.id,
            ])
    }

    func topics() async throws -> TopicList { try await send("GET", ["topics"]) }
    func topic(_ id: String) async throws -> ItemsOfTopic { try await send("GET", ["topics", id]) }
}

/// The search as it stands: what is asked, and what was found with the API or on the phone.
@Observable
final class SearchModel {
    /// Why a search found what it did, or nothing.
    enum Reach { case everything, phone, needsConnection }

    var ask = SearchAsk()
    private(set) var results: [SearchResult]?
    private(set) var failure: Failure?
    private(set) var reach = Reach.everything
    private(set) var recent: [SearchAsk] = []
    private(set) var topics: [SearchPlace] = []
    private(set) var collections: [SearchPlace] = []
    /// The items of what was found that the phone held then: one it holds no more was deleted since.
    private var held: Set<String> = []

    // MARK: What can be narrowed to

    /// The names of the Collections, and of the Topics as they were last read and then as they are.
    func readPlaces(_ library: Library) async {
        readCollections(library)
        take(library.kept.last("topics", as: TopicList.self))
        // Without them the search works as it is.
        take(try? await library.read("topics") { try await library.api.topics() })
    }

    private func readCollections(_ library: Library) {
        collections = (library.kept.collections ?? []).map { SearchPlace(id: $0.id, name: $0.name) }
    }

    private func take(_ topics: TopicList?) {
        if let topics { self.topics = topics.topics.map { SearchPlace(id: $0.id, name: $0.name) } }
    }

    /// What the words could be the name of: a word of it begins with them.
    var offers: [SearchToken] {
        let typed = Self.plain(ask.typed)
        guard typed.count > 1 else { return [] }
        func isMeant(_ name: String) -> Bool {
            let name = Self.plain(name)
            return name.hasPrefix(typed) || name.contains(" \(typed)")
        }
        let all =
            [.notes] + ItemType.kinds.map(SearchToken.type) + topics.map(SearchToken.topic)
            + collections.map(SearchToken.collection)
        return Array(all.filter { isMeant($0.words) && !ask.tokens.contains($0) }.prefix(3))
    }

    private static func plain(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }

    /// Takes an offer: its name was all that was typed.
    func take(_ offer: SearchToken) {
        ask.add(offer)
        ask.words = ""
    }

    // MARK: Searching

    func search(_ library: Library) async {
        var ask = self.ask
        guard ask.isAsked else {
            results = nil
            failure = nil
            return
        }
        // The member is still typing: one question for a word, not one for each letter.
        if !ask.typed.isEmpty, (try? await Task.sleep(for: .milliseconds(350))) == nil { return }
        // One that was made on the phone has another id once it was sent.
        if let collection = ask.collection { ask.collection?.id = library.kept.real(collection.id) }
        do {
            let found =
                ask.typed.isEmpty
                ? try await Self.list(ask, library) : try await library.api.search(ask).results
            guard !Task.isCancelled else { return }
            take(found.filter { $0.place != nil }, library)
            reach = .everything
            failure = nil
        } catch let error as Failure where error.isOffline {
            guard !Task.isCancelled else { return }
            await searchPhone(self.ask, library)
        } catch let error as Failure {
            results = nil
            failure = error
        } catch {}
    }

    /// The items of a Topic, a Collection or a kind, when no words are given.
    private static func list(_ ask: SearchAsk, _ library: Library) async throws -> [SearchResult] {
        var items: [Item]?
        if let collection = ask.collection { items = library.kept.items(in: collection.id) }
        if let topic = ask.topic {
            let about = try await library.api.topic(topic.id).items
            let ids = Set(about.map(\.id))
            items = items?.filter { ids.contains($0.id) } ?? about
        }
        return (items ?? library.kept.items(type: ask.type, limit: 200))
            .filter { ask.type == nil || $0.type == ask.type }
            .map { SearchResult(itself: $0) }
    }

    /// What the phone holds of it. Which Topic an item is about, only the API knows.
    private func searchPhone(_ ask: SearchAsk, _ library: Library) async {
        failure = nil
        guard ask.topic == nil else {
            reach = .needsConnection
            results = []
            return
        }
        let all = await library.find(ask.words, limit: ask.isNarrowed ? 500 : 50)
        // Something else is asked by now.
        guard ask == self.ask, !Task.isCancelled else { return }
        reach = .phone
        let filed = ask.collection.map { Set(library.kept.items(in: $0.id).map(\.id)) }
        let found = all.filter { result in
            (filed == nil || result.itemId.map { filed?.contains($0) == true } == true)
                && (ask.kind == nil || result.kind == ask.kind)
                && (ask.type == nil || result.itemId.flatMap(library.kept.item)?.type == ask.type)
        }
        take(Array(found.prefix(50)), library)
    }

    /// What is found on the phone follows what the phone holds: its first reading may still run.
    func follow(_ library: Library) async {
        readCollections(library)
        guard let results else { return }
        if reach == .phone {
            if ask.isAsked { await searchPhone(ask, library) }
        } else {
            hold(results, library)
        }
    }

    private func take(_ found: [SearchResult], _ library: Library) {
        held = []
        hold(found, library)
        results = found
    }

    /// Also what the phone came to hold after it was found.
    private func hold(_ found: [SearchResult], _ library: Library) {
        held.formUnion(found.compactMap(\.itemId).filter { library.kept.item($0) != nil })
    }

    /// What was found, without what was deleted since.
    func shown(_ library: Library) -> [SearchResult] {
        (results ?? []).filter { result in
            guard let item = result.itemId, held.contains(item) else { return true }
            return library.kept.item(item) != nil
        }
    }

    // MARK: The last searches

    func readRecent(_ library: Library) { recent = library.kept.searches }

    func remember(_ library: Library) {
        library.remember(search: ask)
        readRecent(library)
    }

    func forget(_ search: SearchAsk?, _ library: Library) {
        library.kept.forget(search: search)
        readRecent(library)
    }
}

extension SearchResult {
    /// An item that is listed as it is, and was not looked for by words.
    init(itself item: Item) {
        self.init(
            kind: .item, id: item.id, itemId: item.id, title: item.name, snippet: "", pageKind: nil,
            matchedBy: [], score: 0, withheld: nil)
    }

    /// What it opens: a page, or the item it is of, at the highlight.
    var place: LibraryPlace? {
        if kind == .page { return .page(id) }
        return itemId.map { .item($0, at: kind == .highlight ? id : nil) }
    }
}
