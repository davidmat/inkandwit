import Foundation

/// What the account's sheet asks of the API: Collections, the Writing desk, Deleted and Membership.
extension API {
    // MARK: Collections

    /// All of them; for an item, with those the Librarian suggests for it.
    func collections(for item: String? = nil) async throws -> CollectionList {
        try await send("GET", ["collections"], query: ["for": item])
    }

    func collection(_ id: String) async throws -> CollectionDetail {
        try await send("GET", ["collections", id])
    }

    /// Makes one, or answers the one of that name.
    func makeCollection(_ name: String) async throws -> LibraryCollection {
        try await send("POST", ["collections"], body: ["name": name])
    }

    func rename(collection id: String, to name: String) async throws -> LibraryCollection {
        try await send("PATCH", ["collections", id], body: ["name": name])
    }

    func keep(collection id: String, fromPublication kept: Bool) async throws -> LibraryCollection {
        try await send("PATCH", ["collections", id], body: ["notForPublication": kept])
    }

    func removeCollection(_ id: String) async throws { try await run("DELETE", ["collections", id]) }

    func remove(_ item: String, fromCollection id: String) async throws {
        try await run("DELETE", ["collections", id, "items", item])
    }

    func collections(of item: String) async throws -> ItemCollections {
        try await send("GET", ["items", item, "collections"])
    }

    func put(_ item: String, in collections: [String]) async throws -> ItemCollections {
        try await send(
            "PUT", ["items", item, "collections"], body: ItemCollections(collectionIds: collections))
    }

    // MARK: Deleted

    func deleted() async throws -> ItemList {
        try await send("GET", ["items"], query: ["view": "deleted", "limit": "200"])
    }

    /// Deletes an item in Deleted for good.
    func erase(_ item: String) async throws {
        do {
            try await run("DELETE", ["items", item], query: ["permanently": "true"])
        } catch let failure as Failure where failure.status == 404 {
            // It is gone already.
        }
    }

    // MARK: The Writing desk

    func pitches() async throws -> PitchList { try await send("GET", ["pitches"]) }
    func dismiss(pitch id: String) async throws -> Pitch {
        try await send("POST", ["pitches", id, "dismiss"])
    }

    /// The Publicist writes a starter draft, which takes it a while.
    func starterDraft(of pitch: String) async throws -> Draft {
        try await send("POST", ["pitches", pitch, "draft"], patience: 180)
    }

    func drafts() async throws -> DraftList { try await send("GET", ["drafts"]) }
    func draft(_ id: String) async throws -> Draft { try await send("GET", ["drafts", id]) }

    func startDraft(_ title: String, _ format: PitchFormat) async throws -> Draft {
        try await send("POST", ["drafts"], body: ["title": title, "format": format.rawValue])
    }

    func deleteDraft(_ id: String) async throws {
        do {
            try await run("DELETE", ["drafts", id])
        } catch let failure as Failure where failure.status == 404 {
            // It is gone already.
        }
    }

    /// Records where the member published it; nothing is sent there.
    func published(_ draft: String, at address: String) async throws -> Draft {
        try await send("POST", ["drafts", draft, "publish"], body: ["url": address])
    }

    func notPublished(_ draft: String) async throws -> Draft {
        try await send("DELETE", ["drafts", draft, "publish"])
    }

    // MARK: Membership

    func membership() async throws -> Membership { try await send("GET", ["membership"]) }
    func card() async throws -> MembershipCard { try await send("GET", ["membership", "card"]) }

    /// Changes what is named and nothing else.
    func change(_ change: MembershipChange) async throws -> Membership {
        try await send("PATCH", ["membership"], body: change)
    }

    func memories() async throws -> OwnerMemoryList { try await send("GET", ["memories"]) }

    func remember(_ kind: OwnerMemoryKind, _ body: String, on day: String?) async throws {
        try await run(
            "POST", ["memories"],
            body: ["kind": kind.rawValue, "body": body, "onDate": day].compactMapValues { $0 })
    }

    /// Corrects its words and its day; without a day it has none.
    func correct(_ memory: String, _ body: String, on day: String?) async throws {
        struct Change: Encodable {
            var body: String
            var onDate: String?
            enum CodingKeys: CodingKey { case body, onDate }
            func encode(to encoder: Encoder) throws {
                var container = encoder.container(keyedBy: CodingKeys.self)
                try container.encode(body, forKey: .body)
                // Said also when there is none: left out, the old day would stay.
                try container.encode(onDate, forKey: .onDate)
            }
        }
        try await run("PATCH", ["memories", memory], body: Change(body: body, onDate: day))
    }

    func mark(_ memory: String, _ state: OwnerMemoryState) async throws {
        try await run("PATCH", ["memories", memory], body: ["state": state.rawValue])
    }

    func forget(_ memory: String) async throws {
        do {
            try await run("DELETE", ["memories", memory])
        } catch let failure as Failure where failure.status == 404 {
            // It is forgotten already.
        }
    }
}

/// The settings a change carries: any of them, and nothing for one that stays as it is.
nonisolated struct MembershipChange: Encodable, Equatable, Sendable {
    nonisolated struct Settings: Encodable, Equatable, Sendable {
        var interests: [String]?
        var exclusions: [String]?
        var boldness: Boldness?
        var bulletinFrequency: String?
        var recall: Bool?
        var pushNotifications: Bool?
        var publicist: Publicist?
    }
    nonisolated struct Publicist: Encodable, Equatable, Sendable {
        var formats: [PitchFormat]?
        var pitchesPerWeek: Int?
        var notes: String?
    }
    var settings: Settings?
    var notes: String?
}
