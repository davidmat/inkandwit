import Foundation

/// One change a member makes. It is made on the phone at once, waits in a queue, and is sent in the
/// order it was made (decision 1106). What it creates has an id of the phone's own until the API
/// gave it one (`Edit.newID`).
nonisolated enum Edit: Codable, Equatable, Sendable {
    case move(item: String, shelf: Shelf)
    /// What the member keeps an item from (decision 1430).
    case hold(item: String, from: Held, isOn: Bool)
    case delete(item: String)
    case restore(item: String)
    case opened(item: String)
    /// `page` is of a PDF whose pages are drawn.
    case place(item: String, offset: Int, fraction: Double, page: Int?)
    /// Where the item's own video or recording is.
    case playing(item: String, at: Double, fraction: Double)
    /// Where a video or a recording in its text is, by its address there.
    case heard(item: String, src: String, at: Double, length: Double)
    case highlight(id: String, item: String, selection: Selection)
    case capture(id: String, item: String, capture: NewCapture)
    case removeHighlight(id: String, item: String)
    case addNote(id: String, highlight: String, item: String, body: String)
    case editNote(id: String, item: String, body: String)
    case removeNote(id: String, item: String)
    case readEntry(id: String, read: Bool)
    /// Every unread entry of a source, of a folder or of all that had arrived by `before`.
    case readEntries(source: String?, folder: String?, before: Double)
    /// The entries on one side of another in a list, or that taken back.
    case readThese(entries: [String], read: Bool)
    case saveEntry(id: String, title: String)
    /// A draft's words as they stand. `base` is the version they were written on, by the API's
    /// clock: one that was changed elsewhere since is not written over (decision 1115).
    case draft(id: String, title: String, body: String, format: PitchFormat, base: Double)
    /// A Collection, by its name as well, for what is said when it turns out to be gone (decision 1580).
    case makeCollection(id: String, name: String)
    case renameCollection(id: String, name: String, from: String)
    /// Whether the Publicist may use what is in it.
    case keepCollection(id: String, name: String, isOn: Bool)
    case removeCollection(id: String, name: String)
    /// Puts an item into a Collection, or takes it out.
    case file(item: String, collection: String, name: String, isIn: Bool)

    static func newID() -> String { "phone-\(UUID().uuidString)" }

    /// Its name alone, for a fault that is told (`Fault`).
    var name: Fault.Change {
        switch self {
        case .move: .move
        case .delete: .delete
        case .restore: .restore
        case .opened: .opened
        case .place: .place
        case .playing: .playing
        case .heard: .heard
        case .highlight: .highlight
        case .capture: .capture
        case .removeHighlight: .removeHighlight
        case .addNote: .addNote
        case .editNote: .editNote
        case .removeNote: .removeNote
        case .readEntry: .readEntry
        case .readEntries: .readEntries
        case .readThese: .readThese
        case .saveEntry: .saveEntry
        case .draft: .draft
        case .hold: .hold
        case .makeCollection: .makeCollection
        case .renameCollection: .renameCollection
        case .keepCollection: .keepCollection
        case .removeCollection: .removeCollection
        case .file: .file
        }
    }

    /// The item, the entry, the draft or the Collection it is about; none for a change to many.
    var item: String {
        switch self {
        case .move(let item, _), .hold(let item, _, _), .delete(let item), .restore(let item),
            .opened(let item),
            .place(let item, _, _, _), .playing(let item, _, _), .heard(let item, _, _, _),
            .highlight(_, let item, _), .capture(_, let item, _), .removeHighlight(_, let item),
            .addNote(_, _, let item, _), .editNote(_, let item, _), .removeNote(_, let item),
            .readEntry(let item, _), .saveEntry(let item, _), .draft(let item, _, _, _, _),
            .makeCollection(let item, _), .renameCollection(let item, _, _),
            .keepCollection(let item, _, _), .removeCollection(let item, _), .file(let item, _, _, _):
            item
        case .readEntries, .readThese: ""
        }
    }

    /// The id of what it creates.
    var made: String? {
        switch self {
        case .highlight(let id, _, _), .capture(let id, _, _), .addNote(let id, _, _, _),
            .makeCollection(let id, _):
            id
        default: nil
        }
    }

    /// Reading by itself: the member would miss nothing of it, so signing out does not ask about it.
    var isReading: Bool {
        switch self {
        case .draft, .hold, .renameCollection, .keepCollection, .file: false
        default: replaces != nil
        }
    }

    /// Whether Up next can be another after it.
    var isOnLibrary: Bool {
        switch self {
        case .opened, .place, .playing, .heard, .readEntry, .readEntries, .readThese, .draft, .hold,
            .makeCollection, .renameCollection, .keepCollection, .removeCollection, .file:
            false
        default: true
        }
    }

    /// The kind of which an item needs only the last to be sent.
    var replaces: String? {
        switch self {
        case .hold(_, let held, _): "hold \(held.rawValue)"
        case .opened: "opened"
        case .place, .playing: "place"
        case .heard(_, let src, _, _): "heard \(src)"
        case .readEntry: "readEntry"
        case .draft: "draft"
        case .renameCollection: "named"
        case .keepCollection: "kept"
        case .file(_, let collection, _, _): "filed \(collection)"
        default: nil
        }
    }

    /// The same with the API's id for something the phone made.
    func renamed(_ old: String, _ new: String) -> Edit {
        func name(_ id: String) -> String { id == old ? new : id }
        return switch self {
        case .removeHighlight(let id, let item): .removeHighlight(id: name(id), item: item)
        case .addNote(let id, let highlight, let item, let body):
            .addNote(id: id, highlight: name(highlight), item: item, body: body)
        case .editNote(let id, let item, let body): .editNote(id: name(id), item: item, body: body)
        case .removeNote(let id, let item): .removeNote(id: name(id), item: item)
        case .makeCollection(let id, let words): .makeCollection(id: name(id), name: words)
        case .renameCollection(let id, let words, let from):
            .renameCollection(id: name(id), name: words, from: from)
        case .keepCollection(let id, let words, let isOn):
            .keepCollection(id: name(id), name: words, isOn: isOn)
        case .removeCollection(let id, let words): .removeCollection(id: name(id), name: words)
        case .file(let item, let collection, let words, let isIn):
            .file(item: item, collection: name(collection), name: words, isIn: isIn)
        default: self
        }
    }

    /// Whether it is about this thing, which another change creates.
    func isOn(_ id: String) -> Bool { renamed(id, "") != self }

    /// What the member is told when the API will not take it: their own words, where there are any.
    var refusal: String {
        func start(_ words: String) -> String { words.count > 80 ? "\(words.prefix(80))…" : words }
        return switch self {
        case .addNote(_, _, _, let body), .editNote(_, _, let body):
            String(localized: "Could not save your note “\(start(body))”.")
        case .highlight(_, _, let selection):
            String(localized: "Could not save your highlight “\(start(selection.quote))”.")
        case .capture: String(localized: "Could not save your capture.")
        case .removeHighlight: String(localized: "Could not remove a highlight.")
        case .removeNote: String(localized: "Could not remove a note.")
        case .delete: String(localized: "Could not delete an item.")
        case .restore: String(localized: "Could not bring back an item.")
        case .move: String(localized: "Could not move an item.")
        case .hold(_, let held, _): String(localized: "Could not change “\(held.words)” of an item.")
        case .opened, .place, .playing, .heard: String(localized: "Could not save where you were.")
        case .readEntry, .readEntries, .readThese: String(localized: "Could not save what you read.")
        case .saveEntry(_, let title): String(localized: "Could not save “\(start(title))” to your library.")
        case .draft(_, let title, _, _, _): String(localized: "Could not save your draft “\(start(title))”.")
        case .makeCollection(_, let name): String(localized: "Could not make the Collection “\(name)”.")
        case .renameCollection(_, let name, let from):
            String(localized: "Could not rename “\(from)” to “\(name)”.")
        case .keepCollection(_, let name, _): String(localized: "Could not change the Collection “\(name)”.")
        case .removeCollection(_, let name): String(localized: "Could not remove the Collection “\(name)”.")
        case .file(_, _, let name, let isIn):
            isIn
                ? String(localized: "Could not put an item in “\(name)”.")
                : String(localized: "Could not take an item out of “\(name)”.")
        }
    }

    /// The Collection it changes, of those that were there before it.
    var collection: String? {
        switch self {
        case .renameCollection(let id, _, _), .keepCollection(let id, _, _),
            .file(_, let id, _, true):
            id
        default: nil
        }
    }

    /// What the member is told when that Collection was removed elsewhere meanwhile.
    var goneWords: String {
        switch self {
        case .renameCollection(_, let name, let from):
            String(
                localized:
                    "The Collection “\(from)” was removed elsewhere, so it could not be renamed to “\(name)”."
            )
        case .file(_, _, let name, _):
            String(
                localized:
                    "The Collection “\(name)” was removed elsewhere. What you put in it is still in the library."
            )
        case .keepCollection(_, let name, _):
            String(localized: "The Collection “\(name)” was removed elsewhere.")
        default: refusal
        }
    }
}

/// What an item can be kept from, by the names the API has for it.
nonisolated enum Held: String, Codable, CaseIterable, Identifiable, Sendable {
    /// From the Publicist (decision 50).
    case publication = "notForPublication"
    /// From every model (decision 33).
    case processing = "doNotProcess"

    var id: Self { self }

    var words: String {
        switch self {
        case .publication: String(localized: "Not for publication")
        case .processing: String(localized: "Do not process")
        }
    }

    /// What it does, which the words alone do not say.
    var meaning: String {
        switch self {
        case .publication: String(localized: "The Publicist never uses it in a pitch or a draft.")
        case .processing:
            String(
                localized:
                    "From now on no AI model reads it: it gets no summary, Topics or links, and the Publicist leaves it out too."
            )
        }
    }

    func isOn(_ item: Item) -> Bool {
        switch self {
        case .publication: item.notForPublication
        case .processing: item.doNotProcess
        }
    }
}

/// A picture, a region of a page or a moment of a video, as the API takes it (`CreateCapture` in
/// packages/schema).
nonisolated struct NewCapture: Codable, Equatable, Sendable {
    struct Picture: Codable, Equatable, Sendable {
        var mediaType: String
        /// In Base64.
        var data: String
    }

    var kind: HighlightKind
    /// Of a picture: its address, and what it says it shows.
    var source: String?
    var alt: String?
    /// Of a page.
    var rect: PageRect?
    /// Of a video: the second, and which video of the text when it is not the item itself.
    var at: Double?
    var src: String?
    /// What the phone itself drew; the API reads a picture of the text by its address.
    var image: Picture?
}

/// What the API answers to a change: the thing as it is now, where it says so.
nonisolated enum Settled {
    case item(Item)
    case highlight(Highlight)
    case note(Note)
    case entry(Entry)
    case draft(Draft)
    /// The words became a draft of their own, because the one they were written in was changed
    /// elsewhere meanwhile, or is gone.
    case apart(Draft, theirs: Draft?)
    case collection(LibraryCollection)
    case nothing
}

extension Failure {
    /// A name is one Collection's alone, in whatever letter case.
    static let nameTaken = Failure(words: String(localized: "Another Collection has that name."), status: 422)
}

extension API {
    /// The library as it is, and then what changed since the cursor, which only the API reads.
    func sync(_ cursor: String?) async throws -> SyncPage {
        try await send("GET", ["sync"], query: ["cursor": cursor])
    }

    /// Sends a change. The key makes one that is sent twice count once, and the age lets the last
    /// one made win, not the last to arrive.
    func send(_ waiting: WaitingEdit, for member: String) async throws -> Settled {
        let age = max(0, Int(milliseconds() - waiting.made))
        var headers = [
            "Idempotency-Key": waiting.key, "Library-User": member, "Change-Age": String(age),
        ]
        switch waiting.edit {
        case .move(let item, let shelf):
            return .item(
                try await send(
                    "PUT", ["items", item, "shelf"], body: ["shelf": shelf.rawValue],
                    headers: headers))
        case .hold(let item, let held, let isOn):
            return .item(
                try await send(
                    "PATCH", ["items", item], body: [held.rawValue: isOn], headers: headers))
        case .delete(let item):
            do {
                try await run("DELETE", ["items", item], headers: headers)
            } catch let failure as Failure where failure.status == 404 {
                // It is gone already.
            }
            return .nothing
        case .restore(let item):
            do {
                return .item(
                    try await send("POST", ["items", item, "restore"], headers: headers))
            } catch let failure as Failure where failure.status == 409 {
                // It is back already.
                return .item(try await self.item(item))
            }
        case .opened(let item):
            return .item(try await send("POST", ["items", item, "opened"], headers: headers))
        case .place(let item, let offset, let fraction, let page):
            return try await place(
                item, Place(offset: offset, page: page, fraction: fraction), headers)
        case .playing(let item, let at, let fraction):
            return try await place(item, Place(position: at, fraction: fraction), headers)
        case .heard(let item, let src, let at, let length):
            struct Heard: Encodable {
                var src: String
                var at: Double
                var duration: Double
            }
            return .item(
                try await send(
                    "PUT", ["items", item, "media", "place"],
                    body: Heard(src: src, at: at, duration: length), headers: headers))
        case .highlight(_, let item, let selection):
            let made: HighlightCreated = try await send(
                "POST", ["items", item, "highlights"], body: selection, headers: headers)
            return .highlight(made.highlight)
        case .capture(_, let item, let capture):
            let made: HighlightCreated = try await send(
                "POST", ["items", item, "captures"], body: capture, headers: headers)
            return .highlight(made.highlight)
        case .removeHighlight(let id, _):
            return try await remove(["highlights", id], headers)
        case .addNote(_, let highlight, let item, let body):
            do {
                return .note(
                    try await send(
                        "POST", ["notes"],
                        body: ["targetType": "highlight", "targetId": highlight, "body": body],
                        headers: headers))
            } catch let failure as Failure where failure.status == 409 {
                // A note was written on it elsewhere meanwhile: one note holds both.
                let marks = try await highlights(item)
                guard let theirs = marks.notes.first(where: { $0.targetId == highlight }) else {
                    throw failure
                }
                if theirs.body.contains(body) { return .note(theirs) }
                headers["Idempotency-Key"] = "\(waiting.key)-both"
                headers["Change-Age"] = "0"
                return .note(
                    try await send(
                        "PATCH", ["notes", theirs.id], body: ["body": "\(theirs.body)\n\n\(body)"],
                        headers: headers))
            }
        case .editNote(let id, _, let body):
            return .note(
                try await send("PATCH", ["notes", id], body: ["body": body], headers: headers))
        case .removeNote(let id, _):
            return try await remove(["notes", id], headers)
        case .readEntry(let id, let read):
            return .entry(
                try await send(
                    "POST", ["entries", id, "read"], body: ["read": read], headers: headers))
        case .readEntries(let source, let folder, let before):
            struct Read: Encodable {
                var source: String?
                var folder: String?
                var before: Int
            }
            try await run(
                "POST", ["entries", "read"],
                body: Read(source: source, folder: folder, before: Int(before)), headers: headers)
            return .nothing
        case .readThese(let entries, let read):
            struct Read: Encodable {
                var ids: [String]
                var read: Bool
            }
            // The most the API takes at once (`MAX_ENTRIES_READ` in packages/schema). Sent again, each
            // sets the same.
            for start in stride(from: 0, to: entries.count, by: 500) {
                let some = Array(entries[start..<min(start + 500, entries.count)])
                try await run(
                    "POST", ["entries", "read"], body: Read(ids: some, read: read), headers: headers)
            }
            return .nothing
        case .saveEntry(let id, _):
            let saved: EntrySaved = try await send(
                "POST", ["entries", id, "save"], headers: headers)
            return .entry(saved.entry)
        case .draft(let id, let title, let body, let format, let base):
            struct Words: Encodable {
                var title: String
                var body: String
                var format: PitchFormat
                var basedOn: Double?
            }
            var words = Words(title: title, body: body, format: format, basedOn: base)
            let theirs: Draft?
            do {
                return .draft(
                    try await send("PATCH", ["drafts", id], body: words, headers: headers))
            } catch let failure as Failure where failure.status == 404 {
                theirs = nil
            } catch let failure as Failure where failure.status == 409 {
                let now = try await draft(id)
                if now.title == title, now.body == body, now.format == format { return .draft(now) }
                // Not changed at all: the same change is being made right now.
                if now.updatedAt == base { throw failure }
                theirs = now
            }
            words.basedOn = nil
            headers["Idempotency-Key"] = "\(waiting.key)-apart"
            return .apart(
                try await send("POST", ["drafts"], body: words, headers: headers), theirs: theirs)
        case .makeCollection(_, let name):
            return .collection(
                try await send("POST", ["collections"], body: ["name": name], headers: headers))
        case .renameCollection(let id, let name, _):
            do {
                return .collection(
                    try await send("PATCH", ["collections", id], body: ["name": name], headers: headers))
            } catch let failure as Failure where failure.status == 409 {
                // Or the same change is being made right now.
                let all = try await collections().collections
                let isTaken = all.contains { $0.id != id && $0.isNamed(name) }
                throw isTaken ? Failure.nameTaken : failure
            }
        case .keepCollection(let id, _, let isOn):
            return .collection(
                try await send(
                    "PATCH", ["collections", id], body: ["notForPublication": isOn], headers: headers))
        case .removeCollection(let id, _): return try await remove(["collections", id], headers)
        case .file(let item, let collection, _, false):
            return try await remove(["collections", collection, "items", item], headers)
        case .file(let item, let collection, _, true):
            do {
                try await run(
                    "POST", ["collections", collection, "items"], body: ["itemId": item], headers: headers)
            } catch let failure as Failure where failure.status == 404 {
                // When it is the item that is gone, reading what changed says so.
                _ = try await self.collection(collection)
            }
            return .nothing
        }
    }

    private struct Place: Encodable {
        var offset: Int?
        var position: Double?
        var page: Int?
        var fraction: Double
    }

    private func place(_ item: String, _ place: Place, _ headers: [String: String]) async throws
        -> Settled
    {
        .item(try await send("PUT", ["items", item, "progress"], body: place, headers: headers))
    }

    private func remove(_ path: [String], _ headers: [String: String]) async throws -> Settled {
        do {
            try await run("DELETE", path, headers: headers)
        } catch let failure as Failure where failure.status == 404 {
            // It is gone already.
        }
        return .nothing
    }
}

extension LibraryCollection {
    nonisolated func isNamed(_ name: String) -> Bool { isSame(self.name, name) }
}

extension ListedCollection {
    nonisolated func isNamed(_ name: String) -> Bool { isSame(self.name, name) }

    /// Without how many it holds.
    nonisolated var plain: LibraryCollection {
        LibraryCollection(
            id: id, name: name, notForPublication: notForPublication, createdAt: createdAt,
            updatedAt: updatedAt)
    }
}

/// Whether the API takes the two for one name.
private nonisolated func isSame(_ one: String, _ other: String) -> Bool {
    one.compare(other, options: .caseInsensitive) == .orderedSame
}

/// Now, as the API writes a time.
nonisolated func milliseconds() -> Double { (Date.now.timeIntervalSince1970 * 1000).rounded() }
