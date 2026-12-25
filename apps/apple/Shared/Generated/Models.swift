// Generated from packages/api-client/openapi.json. Do not edit: run `pnpm --filter @library/apple generate`.

import Foundation

nonisolated struct ApiError: Codable, Hashable, Sendable {
    var error: String
    // issues: not read by the app.
}

nonisolated struct AppSession: Codable, Hashable, Sendable {
    var token: String
    var expiresAt: Int
}

nonisolated struct HighlightCapture: Codable, Hashable, Sendable {
    var source: String?
    var mediaType: String?
    var at: Double?
    var description: String?
    var descriptionStatus: DescriptionStatus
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

nonisolated struct Me: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var admin: Bool
}

nonisolated struct MediaPlace: Codable, Hashable, Sendable {
    var src: String
    var at: Double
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

nonisolated struct PageRect: Codable, Hashable, Sendable {
    var page: Int
    var x: Double
    var y: Double
    var w: Double
    var h: Double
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

nonisolated struct SaveResponse: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var type: ItemType
    var status: ItemStatus
    var shelf: Shelf?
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

nonisolated struct SyncGone: Codable, Hashable, Sendable, Identifiable {
    var entity: String
    var id: String
}

nonisolated struct SyncPage: Codable, Hashable, Sendable {
    var items: [Item]
    var texts: [SyncText]
    var highlights: [Highlight]
    var notes: [Note]
    var gone: [SyncGone]
    var first: Bool
    var last: Bool
    var cursor: String
    var more: Bool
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
}

nonisolated struct UpNext: Codable, Hashable, Sendable {
    var entries: [UpNextEntry]
}

nonisolated struct UpNextEntry: Codable, Hashable, Sendable {
    var rank: Int
    var reason: String
    var item: Item
}
