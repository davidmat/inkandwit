import Foundation

/// One change a member makes. It is made on the phone at once, waits in a queue, and is sent in the
/// order it was made (decision 1106). What it creates has an id of the phone's own until the API
/// gave it one (`Edit.newID`).
nonisolated enum Edit: Codable, Equatable, Sendable {
    case move(item: String, shelf: Shelf)
    case delete(item: String)
    case restore(item: String)
    case opened(item: String)
    case place(item: String, offset: Int, fraction: Double)
    case highlight(id: String, item: String, selection: Selection)
    case removeHighlight(id: String, item: String)
    case addNote(id: String, highlight: String, item: String, body: String)
    case editNote(id: String, item: String, body: String)
    case removeNote(id: String, item: String)
    case readEntry(id: String, read: Bool)
    /// Every unread entry of a source, of a folder or of all that had arrived by `before`.
    case readEntries(source: String?, folder: String?, before: Double)
    case saveEntry(id: String, title: String)

    static func newID() -> String { "phone-\(UUID().uuidString)" }

    /// The item or the entry it is about; none for a change to many.
    var item: String {
        switch self {
        case .move(let item, _), .delete(let item), .restore(let item), .opened(let item),
            .place(let item, _, _), .highlight(_, let item, _), .removeHighlight(_, let item),
            .addNote(_, _, let item, _), .editNote(_, let item, _), .removeNote(_, let item),
            .readEntry(let item, _), .saveEntry(let item, _):
            item
        case .readEntries: ""
        }
    }

    /// The id of what it creates.
    var made: String? {
        switch self {
        case .highlight(let id, _, _), .addNote(let id, _, _, _): id
        default: nil
        }
    }

    /// Reading by itself: the member would miss nothing of it, so signing out does not ask about it.
    var isReading: Bool { replaces != nil }

    /// Whether Up next can be another after it.
    var isOnLibrary: Bool {
        switch self {
        case .opened, .place, .readEntry, .readEntries: false
        default: true
        }
    }

    /// The kind of which an item needs only the last to be sent.
    var replaces: String? {
        switch self {
        case .opened: "opened"
        case .place: "place"
        case .readEntry: "readEntry"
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
            "Could not save your note “\(start(body))”."
        case .highlight(_, _, let selection):
            "Could not save your highlight “\(start(selection.quote))”."
        case .removeHighlight: "Could not remove a highlight."
        case .removeNote: "Could not remove a note."
        case .delete: "Could not delete an item."
        case .restore: "Could not bring back an item."
        case .move: "Could not move an item."
        case .opened, .place: "Could not save where you were."
        case .readEntry, .readEntries: "Could not save what you read."
        case .saveEntry(_, let title): "Could not save “\(start(title))” to your library."
        }
    }
}

/// What the API answers to a change: the thing as it is now, where it says so.
nonisolated enum Settled {
    case item(Item)
    case highlight(Highlight)
    case note(Note)
    case entry(Entry)
    case nothing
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
        case .place(let item, let offset, let fraction):
            struct Place: Encodable {
                var offset: Int
                var fraction: Double
            }
            return .item(
                try await send(
                    "PUT", ["items", item, "progress"],
                    body: Place(offset: offset, fraction: fraction), headers: headers))
        case .highlight(_, let item, let selection):
            let made: HighlightCreated = try await send(
                "POST", ["items", item, "highlights"], body: selection, headers: headers)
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
        case .saveEntry(let id, _):
            let saved: EntrySaved = try await send(
                "POST", ["entries", id, "save"], headers: headers)
            return .entry(saved.entry)
        }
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

/// Now, as the API writes a time.
nonisolated func milliseconds() -> Double { (Date.now.timeIntervalSince1970 * 1000).rounded() }
