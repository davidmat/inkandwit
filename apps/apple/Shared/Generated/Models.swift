// Generated from packages/api-client/openapi.json. Do not edit: run `pnpm --filter @library/apple generate`.

import Foundation

nonisolated struct Acquisition: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var url: String
    var title: String?
    var reason: String
    var origin: AcquisitionOrigin
    var entryId: String?
    var highlightId: String?
    var state: AcquisitionState
    var itemId: String?
    var decidedAt: Double?
    var createdAt: Double
}

nonisolated struct AcquisitionOrigin: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let periodicals = AcquisitionOrigin(rawValue: "periodicals")
    static let reference = AcquisitionOrigin(rawValue: "reference")
    static let webSearch = AcquisitionOrigin(rawValue: "web_search")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct AcquisitionState: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let pending = AcquisitionState(rawValue: "pending")
    static let accepted = AcquisitionState(rawValue: "accepted")
    static let declined = AcquisitionState(rawValue: "declined")
    static let withdrawn = AcquisitionState(rawValue: "withdrawn")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct Activity: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var role: ActivityRole
    var origin: ActivityOrigin?
    var action: String
    var targetType: String
    var targetId: String
    var summary: String
    var reason: String
    var undoneAt: Double?
    var createdAt: Double
    var there: Bool?
}

nonisolated struct ActivityList: Codable, Hashable, Sendable {
    var activities: [Activity]
    var next: String?
}

nonisolated struct ActivityOrigin: Codable, Hashable, Sendable {
    var via: String
    var clientId: String?
    var clientName: String?
    var commentId: String?
    var pageId: String?
    var messageId: String?
}

nonisolated struct ActivityRole: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let librarian = ActivityRole(rawValue: "librarian")
    static let publicist = ActivityRole(rawValue: "publicist")
    static let assistant = ActivityRole(rawValue: "assistant")
    static let owner = ActivityRole(rawValue: "owner")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct ApiError: Codable, Hashable, Sendable {
    var error: String
    // issues: not read by the app.
}

nonisolated struct AppSession: Codable, Hashable, Sendable {
    var token: String
    var expiresAt: Int
}

nonisolated struct BlockTranscript: Codable, Hashable, Sendable {
    var src: String
    var status: MediaStageStatus
    var error: String?
}

nonisolated struct Boldness: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let cautious = Boldness(rawValue: "cautious")
    static let balanced = Boldness(rawValue: "balanced")
    static let bold = Boldness(rawValue: "bold")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct HighlightCapture: Codable, Hashable, Sendable {
    var source: String?
    var mediaType: String?
    var at: Double?
    var description: String?
    var descriptionStatus: DescriptionStatus
}

nonisolated struct Card: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var kind: CardKind
    var origin: CardOrigin
    var state: CardState
    var body: String
    var refs: [CardRef]
    var actions: [CardAction]
    var lines: [CardLine]
    var acquisition: Acquisition?
    var answer: String?
    var chatMessageId: String?
    var actedWith: String?
    var actedAt: Double?
    var createdAt: Double
    var updatedAt: Double
}

nonisolated struct CardActed: Codable, Hashable, Sendable {
    var card: Card
    var itemId: String?
    var sourceId: String?
}

nonisolated struct CardAction: Codable, Hashable, Sendable {
    var key: String
    var label: String
}

nonisolated struct CardKind: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let recommendation = CardKind(rawValue: "recommendation")
    static let acquisition = CardKind(rawValue: "acquisition")
    static let insight = CardKind(rawValue: "insight")
    static let contradiction = CardKind(rawValue: "contradiction")
    static let connection = CardKind(rawValue: "connection")
    static let sourceSuggestion = CardKind(rawValue: "source_suggestion")
    static let collectionSuggestion = CardKind(rawValue: "collection_suggestion")
    static let encyclopediaUpdate = CardKind(rawValue: "encyclopedia_update")
    static let changes = CardKind(rawValue: "changes")
    static let question = CardKind(rawValue: "question")
    static let recall = CardKind(rawValue: "recall")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct CardLine: Codable, Hashable, Sendable {
    var activityId: String
    var summary: String
    var undone: Bool
}

nonisolated struct CardList: Codable, Hashable, Sendable {
    var cards: [Card]
    var next: String?
}

nonisolated struct CardOrigin: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let automatic = CardOrigin(rawValue: "automatic")
    static let chat = CardOrigin(rawValue: "chat")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct CardRef: Codable, Hashable, Sendable, Identifiable {
    var type: String
    var id: String
    var label: String?
    var quote: String?
    var from: CardRefFrom?
}

nonisolated struct CardRefFrom: Codable, Hashable, Sendable {
    var itemId: String
    var title: String
}

nonisolated struct CardState: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let new = CardState(rawValue: "new")
    static let seen = CardState(rawValue: "seen")
    static let acted = CardState(rawValue: "acted")
    static let dismissed = CardState(rawValue: "dismissed")
    static let faded = CardState(rawValue: "faded")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct ChatAuthor: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let owner = ChatAuthor(rawValue: "owner")
    static let librarian = ChatAuthor(rawValue: "librarian")
    static let assistant = ChatAuthor(rawValue: "assistant")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct ChatHistory: Codable, Hashable, Sendable {
    var messages: [ChatMessage]
    var keepDays: Int
}

nonisolated struct ChatMessage: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var author: ChatAuthor
    var authorName: String?
    var body: String
    var outside: String?
    var citations: [Citation]
    var steps: [String]
    var status: ChatStatus
    var replyTo: String?
    var subject: Card?
    var cards: [Card]
    var pageId: String?
    var failure: String?
    var cut: Bool?
    var outsideSources: [OutsideSource]?
    var changes: [Activity]?
    var createdAt: Double
}

nonisolated struct ChatSaved: Codable, Hashable, Sendable {
    var pageId: String
    var message: ChatMessage
}

nonisolated struct ChatSent: Codable, Hashable, Sendable {
    var message: ChatMessage
    var answer: ChatMessage
}

nonisolated struct ChatStatus: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let pending = ChatStatus(rawValue: "pending")
    static let answering = ChatStatus(rawValue: "answering")
    static let done = ChatStatus(rawValue: "done")
    static let failed = ChatStatus(rawValue: "failed")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct Citation: Codable, Hashable, Sendable, Identifiable {
    var type: String
    var id: String
    var itemId: String?
    var title: String?
    var quote: String?
}

nonisolated struct CitationAsOf: Codable, Hashable, Sendable {
    var day: String
    var basis: String
}

nonisolated struct CitationType: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let item = CitationType(rawValue: "item")
    static let highlight = CitationType(rawValue: "highlight")
    static let note = CitationType(rawValue: "note")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct CitedPassage: Codable, Hashable, Sendable {
    var quote: String
    var verbatim: Bool
}

nonisolated struct ClaimVerdict: Codable, Hashable, Sendable {
    var claim: Int
    var supported: Bool
    var reason: String
}

nonisolated struct LibraryCollection: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var notForPublication: Bool
    var createdAt: Double
    var updatedAt: Double
}

nonisolated struct CollectionDetail: Codable, Hashable, Sendable {
    var collection: LibraryCollection
    var items: [Item]
}

nonisolated struct CollectionItem: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var collectionId: String
    var itemId: String
    var createdAt: Double
}

nonisolated struct CollectionList: Codable, Hashable, Sendable {
    var collections: [ListedCollection]
    var suggested: [String]
}

nonisolated struct CommentKind: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let correction = CommentKind(rawValue: "correction")
    static let suggestion = CommentKind(rawValue: "suggestion")
    static let mark = CommentKind(rawValue: "mark")
    static let question = CommentKind(rawValue: "question")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct CommentMark: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let key = CommentMark(rawValue: "key")
    static let doubt = CommentMark(rawValue: "doubt")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct CommentMessage: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var author: String
    var body: String
    var revision: Int?
    var createdAt: Double
}

nonisolated struct CommentMove: Codable, Hashable, Sendable {
    var activityId: String
    var action: String
    var itemId: String
    var title: String
    var shelf: Shelf?
    var undone: Bool
}

nonisolated struct CommentState: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let open = CommentState(rawValue: "open")
    static let answered = CommentState(rawValue: "answered")
    static let reopened = CommentState(rawValue: "reopened")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct CommentWaits: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let answering = CommentWaits(rawValue: "answering")
    static let resting = CommentWaits(rawValue: "resting")
    static let again = CommentWaits(rawValue: "again")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct ConnectorInfo: Codable, Hashable, Sendable {
    var kind: String
    var label: String
    var description: String
    var fields: [SourceField]
    var accountFields: [SourceField]?
    var listFormat: ConnectorInfoListFormat?
    var finds: String?
    var makes: String?
}

nonisolated struct ConnectorInfoListFormat: Codable, Hashable, Sendable {
    var name: String
    var accept: String
}

nonisolated struct ConnectorList: Codable, Hashable, Sendable {
    var connectors: [ConnectorInfo]
}

nonisolated struct ContentKind: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let full = ContentKind(rawValue: "full")
    static let excerpt = ContentKind(rawValue: "excerpt")
    static let none = ContentKind(rawValue: "none")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct ContentOrigin: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let feed = ContentOrigin(rawValue: "feed")
    static let page = ContentOrigin(rawValue: "page")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct DescriptionStatus: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let pending = DescriptionStatus(rawValue: "pending")
    static let done = DescriptionStatus(rawValue: "done")
    static let skipped = DescriptionStatus(rawValue: "skipped")
    static let failed = DescriptionStatus(rawValue: "failed")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct DiscoveredSource: Codable, Hashable, Sendable {
    var settings: [String: String]
    var title: String?
    var detail: String?
    var latest: [DiscoveredSourceLatest]
    // self: not read by the app.
    var sourceId: String?
}

nonisolated struct DiscoveredSourceLatest: Codable, Hashable, Sendable {
    var title: String
    var publishedAt: Double?
}

nonisolated struct Draft: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var pitchId: String?
    var format: PitchFormat
    var topic: String
    var title: String
    var body: String
    var citations: [DraftCitation]
    var publishedAt: Double?
    var publishedUrl: String?
    var createdAt: Double
    var updatedAt: Double
}

nonisolated struct DraftCitation: Codable, Hashable, Sendable, Identifiable {
    var type: SourceRefType
    var id: String
    var itemId: String
    var title: String
    var url: String
    var quote: String?
    var note: String?
    var owner: Bool
    var publishable: Bool
}

nonisolated struct DraftList: Codable, Hashable, Sendable {
    var drafts: [Draft]
}

nonisolated struct Enclosure: Codable, Hashable, Sendable {
    var url: String
    var type: String?
    var length: Double?
    var duration: Double?
    var transcript: String?
}

nonisolated struct EncyclopediaIndex: Codable, Hashable, Sendable {
    var kinds: [EncyclopediaIndexKinds]
    var topics: [EncyclopediaIndexTopics]
    var recent: [EncyclopediaIndexRecent]
    var total: Int
}

nonisolated struct EncyclopediaIndexKinds: Codable, Hashable, Sendable {
    var key: String
    var name: String
    var pages: Int
}

nonisolated struct EncyclopediaIndexRecent: Codable, Hashable, Sendable {
    var page: PageSummary
    var cause: PageRevisionCause
    var causes: [PageRevisionCause]
    var changes: Int
    var createdAt: Double
}

nonisolated struct EncyclopediaIndexTopics: Codable, Hashable, Sendable {
    var page: PageSummary
    var items: Int
    var pages: [PageSummary]
}

nonisolated struct EnrichmentStatus: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let pending = EnrichmentStatus(rawValue: "pending")
    static let running = EnrichmentStatus(rawValue: "running")
    static let done = EnrichmentStatus(rawValue: "done")
    static let skipped = EnrichmentStatus(rawValue: "skipped")
    static let failed = EnrichmentStatus(rawValue: "failed")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct Entry: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var sourceId: String
    var sourceTitle: String?
    var url: String
    var title: String?
    var author: String?
    var publishedAt: Double?
    var summary: String?
    var state: EntryState
    var itemId: String?
    var readAt: Double?
    var contentKind: ContentKind
    var image: String?
    var expiresAt: Double
    var createdAt: Double
    var updatedAt: Double
    var sortAt: Double?
}

nonisolated struct EntryContent: Codable, Hashable, Sendable {
    var entryId: String
    var origin: ContentOrigin
    // blocks: not read by the app.
    var words: Int
    var feed: Bool
    var page: String
    var pageError: String?
    var enclosures: [Enclosure]
}

nonisolated struct EntrySaved: Codable, Hashable, Sendable {
    var entry: Entry
    var itemId: String
}

nonisolated struct EntryState: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let unread = EntryState(rawValue: "unread")
    static let read = EntryState(rawValue: "read")
    static let promoted = EntryState(rawValue: "promoted")
    static let saved = EntryState(rawValue: "saved")
    static let expired = EntryState(rawValue: "expired")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct Highlight: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var itemId: String
    var kind: HighlightKind
    var quote: String
    var prefix: String
    var suffix: String
    var position: Position?
    var time: TimeRange?
    var rects: [PageRect]?
    var capture: HighlightCapture?
    var createdAt: Double
    var updatedAt: Double
}

nonisolated struct HighlightCreated: Codable, Hashable, Sendable {
    var highlight: Highlight
    var note: Note?
}

nonisolated struct HighlightKind: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let text = HighlightKind(rawValue: "text")
    static let image = HighlightKind(rawValue: "image")
    static let pdfRegion = HighlightKind(rawValue: "pdf_region")
    static let videoMoment = HighlightKind(rawValue: "video_moment")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct ImportedSource: Codable, Hashable, Sendable {
    var address: String
    var title: String?
    var outcome: String
    var reason: String?
    var sourceId: String?
}

nonisolated struct Item: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var type: ItemType
    var url: String
    var title: String?
    var author: String?
    var publishedOn: String?
    var site: String?
    var language: String?
    var status: ItemStatus
    var error: String?
    var refused: Bool?
    var shelf: Shelf
    var shelfChangedAt: Double
    var shelfChangedBy: ShelfMover
    var touchedAt: Double
    var resurfaced: Bool
    var progress: ReadingProgress
    var readingOffset: Int?
    var readingFraction: Double
    var mediaPosition: Double?
    var mediaPlaces: [MediaPlace]
    var page: Int?
    var triageScore: Double?
    var notForPublication: Bool
    var doNotProcess: Bool
    var enrichment: EnrichmentStatus
    var createdAt: Double
    var updatedAt: Double
    var deletedAt: Double?
}

nonisolated struct ItemCollections: Codable, Hashable, Sendable {
    var collectionIds: [String]
}

nonisolated struct ItemEnrichment: Codable, Hashable, Sendable {
    var itemId: String
    var summary: String?
    var keyPoints: [String]
    var whyItMatters: String?
    var tags: [ItemTag]
    var topics: [Topic]
}

nonisolated struct ItemHighlights: Codable, Hashable, Sendable {
    var highlights: [Highlight]
    var notes: [Note]
}

nonisolated struct ItemList: Codable, Hashable, Sendable {
    var items: [Item]
    var next: String?
}

nonisolated struct ItemMedia: Codable, Hashable, Sendable {
    var itemId: String
    var player: ItemPlayer?
    var transcript: ItemMediaTranscript
    var visual: ItemMediaVisual
    var body: [BlockTranscript]
}

nonisolated struct ItemMediaTranscript: Codable, Hashable, Sendable {
    var status: MediaStageStatus
    var source: String?
    var partial: Bool
    var error: String?
    var possible: Bool?
}

nonisolated struct ItemMediaVisual: Codable, Hashable, Sendable {
    var status: MediaStageStatus
    var scenes: [VisualScene]
    var partial: Bool
    var error: String?
}

nonisolated struct ItemReport: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var note: String
    var createdAt: Double
    var until: Double
    var openedAt: Double?
}

nonisolated struct ItemReportAnswer: Codable, Hashable, Sendable {
    var answer: ReportAnswer
    var words: String?
    var answeredAt: Double
}

nonisolated struct ItemReportState: Codable, Hashable, Sendable {
    var report: ItemReport?
    var answered: ItemReportAnswer?
}

nonisolated struct ItemStatus: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let queued = ItemStatus(rawValue: "queued")
    static let extracting = ItemStatus(rawValue: "extracting")
    static let ready = ItemStatus(rawValue: "ready")
    static let failed = ItemStatus(rawValue: "failed")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct ItemType: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let article = ItemType(rawValue: "article")
    static let video = ItemType(rawValue: "video")
    static let audio = ItemType(rawValue: "audio")
    static let tweet = ItemType(rawValue: "tweet")
    static let pdf = ItemType(rawValue: "pdf")
    static let epub = ItemType(rawValue: "epub")
    static let repo = ItemType(rawValue: "repo")
    static let tool = ItemType(rawValue: "tool")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct ItemsOfTopic: Codable, Hashable, Sendable {
    var topic: Topic
    var items: [Item]
}

nonisolated struct LibrarianRun: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var kind: String
    var status: String
    var model: String?
    var startedAt: Double
    var finishedAt: Double
    var items: Double
    var revisions: Double
    var pages: Double
    var sentences: Double
    var support: Double?
    var unsupported: Double
    var churn: Double?
    var contradictions: Double
}

nonisolated struct LibrarianRunList: Codable, Hashable, Sendable {
    var runs: [LibrarianRun]
    var last30Days: LibrarianRunListLast30Days
}

nonisolated struct LibrarianRunListLast30Days: Codable, Hashable, Sendable {
    var runs: Double
    var items: Double
    var support: Double?
    var unsupported: Double
}

nonisolated struct ItemLink: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var source: LinkEnd
    var target: LinkEnd
    var relation: LinkRelation
    var explanation: String
    var evidence: LinkEvidence
    var confidence: Double
    var decidedBy: String
    var dismissed: Bool
    var createdAt: Double
}

nonisolated struct LinkEnd: Codable, Hashable, Sendable, Identifiable {
    var type: LinkEndType
    var id: String
    var itemId: String?
    var title: String?
    var quote: String
}

nonisolated struct LinkEndType: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let highlight = LinkEndType(rawValue: "highlight")
    static let item = LinkEndType(rawValue: "item")
    static let page = LinkEndType(rawValue: "page")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct LinkEvidence: Codable, Hashable, Sendable {
    var source: String
    var target: String
}

nonisolated struct LinkList: Codable, Hashable, Sendable {
    var links: [ItemLink]
}

nonisolated struct LinkRelation: Codable, Hashable, Sendable {
    var key: String
    var name: String
}

nonisolated struct ListedCollection: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var notForPublication: Bool
    var createdAt: Double
    var updatedAt: Double
    var itemCount: Int
}

nonisolated struct Me: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var admin: Bool
}

nonisolated struct MediaPlace: Codable, Hashable, Sendable {
    var src: String
    var at: Double
    var setAt: Double?
}

nonisolated struct ItemPlayer: Codable, Hashable, Sendable {
    var kind: String
    var videoId: String?
    var src: String?
}

nonisolated struct MediaStageStatus: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let none = MediaStageStatus(rawValue: "none")
    static let pending = MediaStageStatus(rawValue: "pending")
    static let done = MediaStageStatus(rawValue: "done")
    static let failed = MediaStageStatus(rawValue: "failed")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct Membership: Codable, Hashable, Sendable {
    var settings: MembershipSettings
    // rest: not read by the app.
    var notes: String
    var connectorSections: [MembershipConnectorSections]
    var updatedAt: Double?
}

nonisolated struct MembershipCard: Codable, Hashable, Sendable {
    var name: String
    var memberSince: Double
    var memberNumber: Int
    var items: Int
    var highlights: Int
    var pages: Int
}

nonisolated struct MembershipConnectorSections: Codable, Hashable, Sendable {
    var kind: String
    var label: String
    var fields: [SourceField]
}

nonisolated struct MembershipSettings: Codable, Hashable, Sendable {
    var interests: [String]
    var exclusions: [String]
    var boldness: Boldness
    var bulletinFrequency: String
    var recall: Bool
    var pushNotifications: Bool
    var connectors: [String: [String: String]]
    var publicist: PublicistSettings
}

nonisolated struct MyInvite: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var email: String
    var createdAt: Double
    var expiresAt: Double
    var state: MyInviteState
}

nonisolated struct MyInviteState: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let open = MyInviteState(rawValue: "open")
    static let used = MyInviteState(rawValue: "used")
    static let expired = MyInviteState(rawValue: "expired")
    static let withdrawn = MyInviteState(rawValue: "withdrawn")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct MyInvites: Codable, Hashable, Sendable {
    var invites: [MyInvite]
    var left: Int
}

nonisolated struct Note: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var itemId: String?
    var targetType: NoteTarget
    var targetId: String
    var body: String
    var createdAt: Double
    var updatedAt: Double
}

nonisolated struct NoteTarget: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let item = NoteTarget(rawValue: "item")
    static let highlight = NoteTarget(rawValue: "highlight")
    static let page = NoteTarget(rawValue: "page")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct OutsideSource: Codable, Hashable, Sendable {
    var title: String?
    var url: String
}

nonisolated struct OwnerMemory: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var kind: OwnerMemoryKind
    var body: String
    var onDate: String?
    var state: OwnerMemoryState
    var supersededBy: String?
    var source: String
    var sourceId: String?
    var quote: String?
    var createdAt: Double
    var updatedAt: Double
}

nonisolated struct OwnerMemoryKind: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let fact = OwnerMemoryKind(rawValue: "fact")
    static let event = OwnerMemoryKind(rawValue: "event")
    static let task = OwnerMemoryKind(rawValue: "task")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct OwnerMemoryList: Codable, Hashable, Sendable {
    var memories: [OwnerMemory]
}

nonisolated struct OwnerMemoryState: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let current = OwnerMemoryState(rawValue: "current")
    static let superseded = OwnerMemoryState(rawValue: "superseded")
    static let done = OwnerMemoryState(rawValue: "done")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct Page: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var kind: String
    var title: String
    var summary: String
    var status: PageStatus
    var itemId: String?
    var topicId: String?
    var revision: Int
    var unreadOnly: Bool
    var updatedAt: Double
    var body: String
    var citations: [PageCitation]
    var doubts: [PageDoubt]?
    var links: [PageLink]
    var notes: [Note]
    var comments: [PageComment]
    var revisions: [PageRevision]
    var item: Item?
    var topicItems: [Item]
    var mergedInto: String?
    var mergedIntoTitle: String?
    var generatedAt: Double?
    var createdAt: Double
}

nonisolated struct PageCitation: Codable, Hashable, Sendable, Identifiable {
    var type: CitationType
    var id: String
    var itemId: String?
    var title: String?
    var quote: String?
    var shelf: Shelf?
    var asOf: CitationAsOf?
    var capture: PageCitationCapture?
    var passages: [CitedPassage]?
}

nonisolated struct PageCitationCapture: Codable, Hashable, Sendable {
    var kind: String
    var at: Double?
    var hasMedia: Bool
    var description: String?
}

nonisolated struct PageComment: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var pageId: String
    var kind: CommentKind
    var mark: CommentMark?
    var quote: String?
    var anchored: Bool
    var start: Int?
    var end: Int?
    var author: String
    var origin: ActivityOrigin?
    var state: CommentState
    var waits: CommentWaits?
    var messages: [CommentMessage]
    var moves: [CommentMove]
    var createdAt: Double
    var updatedAt: Double
}

nonisolated struct PageDoubt: Codable, Hashable, Sendable {
    var sentence: String
    var why: PageDoubtWhy
}

nonisolated struct PageDoubtWhy: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let figure = PageDoubtWhy(rawValue: "figure")
    static let name = PageDoubtWhy(rawValue: "name")
    static let wording = PageDoubtWhy(rawValue: "wording")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct PageLink: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var relation: PageLinkRelation
    var direction: String
    var page: PageLinkPage
    var explanation: String
}

nonisolated struct PageLinkPage: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var kind: String
    var title: String
}

nonisolated struct PageLinkRelation: Codable, Hashable, Sendable {
    var key: String
    var name: String
}

nonisolated struct PageList: Codable, Hashable, Sendable {
    var pages: [PageSummary]
    var next: String?
}

nonisolated struct PageRect: Codable, Hashable, Sendable {
    var page: Int
    var x: Double
    var y: Double
    var w: Double
    var h: Double
}

nonisolated struct PageRevision: Codable, Hashable, Sendable {
    var revision: Int
    var cause: PageRevisionCause
    var activityId: String?
    var reason: String?
    var undone: Bool?
    var createdAt: Double
}

nonisolated struct PageRevisionCause: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let migration = PageRevisionCause(rawValue: "migration")
    static let source = PageRevisionCause(rawValue: "source")
    static let compile = PageRevisionCause(rawValue: "compile")
    static let upkeep = PageRevisionCause(rawValue: "upkeep")
    static let comment = PageRevisionCause(rawValue: "comment")
    static let chat = PageRevisionCause(rawValue: "chat")
    static let deletion = PageRevisionCause(rawValue: "deletion")
    static let restore = PageRevisionCause(rawValue: "restore")
    static let split = PageRevisionCause(rawValue: "split")
    static let merge = PageRevisionCause(rawValue: "merge")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct PageStatus: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let active = PageStatus(rawValue: "active")
    static let retired = PageStatus(rawValue: "retired")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct PageSummary: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var kind: String
    var title: String
    var summary: String
    var status: PageStatus
    var itemId: String?
    var topicId: String?
    var revision: Int
    var unreadOnly: Bool
    var updatedAt: Double
}

nonisolated struct Pitch: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var angle: String
    var whyNow: String
    var format: PitchFormat
    var topic: String
    var claims: [PitchClaim]
    var support: [ResolvedSource]
    var state: PitchState
    var verdicts: [ClaimVerdict]
    var checkedAt: Double?
    var withheldReason: String?
    var draftId: String?
    var createdAt: Double
}

nonisolated struct PitchClaim: Codable, Hashable, Sendable {
    var text: String
    var sources: [ResolvedSource]
}

nonisolated struct PitchFormat: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let x = PitchFormat(rawValue: "x")
    static let linkedin = PitchFormat(rawValue: "linkedin")
    static let article = PitchFormat(rawValue: "article")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct PitchList: Codable, Hashable, Sendable {
    var pitches: [Pitch]
}

nonisolated struct PitchState: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let checking = PitchState(rawValue: "checking")
    static let ready = PitchState(rawValue: "ready")
    static let withheld = PitchState(rawValue: "withheld")
    static let dismissed = PitchState(rawValue: "dismissed")
    static let drafted = PitchState(rawValue: "drafted")
    static let published = PitchState(rawValue: "published")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct Position: Codable, Hashable, Sendable {
    var start: Int
    var end: Int
}

nonisolated struct ReadingProgress: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let unread = ReadingProgress(rawValue: "unread")
    static let inProgress = ReadingProgress(rawValue: "in_progress")
    static let finished = ReadingProgress(rawValue: "finished")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct PublicistSettings: Codable, Hashable, Sendable {
    var formats: [PitchFormat]
    var pitchesPerWeek: Int
    var notes: String
}

nonisolated struct PushDevice: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var timeZone: String
    var endpoint: String
    var createdAt: Double
    var lastPushAt: Double?
}

nonisolated struct PushDeviceList: Codable, Hashable, Sendable {
    var devices: [PushDevice]
}

nonisolated struct PushKey: Codable, Hashable, Sendable {
    var publicKey: String?
    var apps: Bool
}

nonisolated struct PushTest: Codable, Hashable, Sendable {
    var delivered: Bool
    var status: Double
}

nonisolated struct ReportAnswer: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let looked = ReportAnswer(rawValue: "looked")
    static let fixed = ReportAnswer(rawValue: "fixed")
    static let site = ReportAnswer(rawValue: "site")
    static let working = ReportAnswer(rawValue: "working")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct ResolvedSource: Codable, Hashable, Sendable, Identifiable {
    var type: SourceRefType
    var id: String
    var itemId: String
    var title: String
    var url: String
    var quote: String?
    var note: String?
}

nonisolated struct SaveResponse: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var type: ItemType
    var status: ItemStatus
    var shelf: Shelf?
    var keptBefore: Bool?
}

nonisolated struct SearchKind: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let item = SearchKind(rawValue: "item")
    static let highlight = SearchKind(rawValue: "highlight")
    static let note = SearchKind(rawValue: "note")
    static let page = SearchKind(rawValue: "page")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct SearchResponse: Codable, Hashable, Sendable {
    var results: [SearchResult]
    var meaning: Bool
}

nonisolated struct SearchResult: Codable, Hashable, Sendable, Identifiable {
    var kind: SearchKind
    var id: String
    var itemId: String?
    var title: String?
    var snippet: String
    var pageKind: String?
    var pageId: String?
    var matchedBy: [String]
    var score: Double
    var withheld: Bool?
}

nonisolated struct Shelf: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let reading = Shelf(rawValue: "reading")
    static let reference = Shelf(rawValue: "reference")
    static let done = Shelf(rawValue: "done")
    static let stacks = Shelf(rawValue: "stacks")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct ShelfMover: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let owner = ShelfMover(rawValue: "owner")
    static let system = ShelfMover(rawValue: "system")
    static let librarian = ShelfMover(rawValue: "librarian")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct SignInOffer: Codable, Hashable, Sendable {
    var google: Bool
    var password: Bool
    var signUp: Bool
}

nonisolated struct SourceContent: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let auto = SourceContent(rawValue: "auto")
    static let feed = SourceContent(rawValue: "feed")
    static let page = SourceContent(rawValue: "page")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct SourceDiscovery: Codable, Hashable, Sendable {
    var sources: [DiscoveredSource]
    var problem: String?
}

nonisolated struct SourceField: Codable, Hashable, Sendable {
    var name: String
    var label: String
    var type: String
    var required: Bool
    var placeholder: String?
    var help: String?
}

nonisolated struct SourceImport: Codable, Hashable, Sendable {
    var sources: [ImportedSource]
}

nonisolated struct SourceRefType: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let highlight = SourceRefType(rawValue: "highlight")
    static let note = SourceRefType(rawValue: "note")
    static let item = SourceRefType(rawValue: "item")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct SourceStatus: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

    static let pending = SourceStatus(rawValue: "pending")
    static let ok = SourceStatus(rawValue: "ok")
    static let failing = SourceStatus(rawValue: "failing")

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

nonisolated struct SyncGone: Codable, Hashable, Sendable, Identifiable {
    var entity: String
    var id: String
}

nonisolated struct SyncPage: Codable, Hashable, Sendable {
    var items: [Item]
    var texts: [SyncText]
    var highlights: [Highlight]
    var notes: [Note]
    var collections: [LibraryCollection]
    var collectionItems: [CollectionItem]
    var sources: [SyncSource]
    var entries: [Entry]
    var gone: [SyncGone]
    var first: Bool
    var last: Bool
    var cursor: String
    var more: Bool
}

nonisolated struct SyncSource: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var kind: String
    var address: String
    var title: String?
    var feedTitle: String?
    var folder: String?
    var content: SourceContent
    var iconUrl: String?
    var siteUrl: String?
    var settings: [String: String]
    var status: SourceStatus
    var error: String?
    var lastCheckedAt: Double?
    var nextCheckAt: Double
    var createdAt: Double
    var updatedAt: Double
}

nonisolated struct SyncText: Codable, Hashable, Sendable {
    var itemId: String
    var updatedAt: Double
}

nonisolated struct ItemTag: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
}

nonisolated struct TimeRange: Codable, Hashable, Sendable {
    var start: Double
    var end: Double
}

nonisolated struct Topic: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var description: String
    var pageId: String?
}

nonisolated struct TopicList: Codable, Hashable, Sendable {
    var topics: [TopicListTopics]
}

nonisolated struct TopicListTopics: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var description: String
    var pageId: String?
    var items: Int
}

nonisolated struct UpNext: Codable, Hashable, Sendable {
    var entries: [UpNextEntry]
}

nonisolated struct UpNextEntry: Codable, Hashable, Sendable {
    var rank: Int
    var reason: String
    var item: Item
}

nonisolated struct VisualScene: Codable, Hashable, Sendable {
    var start: Double
    var end: Double
    var text: String
}
