import Foundation

/// A change that waits to be sent.
struct WaitingEdit {
    var place: Int
    /// Sent with every try, so the API makes the change once.
    var key: String
    var edit: Edit
    var made: Double
    /// Answers worth trying again it got in a row, and when the first of them came.
    var failures: Int
    var firstFailedAt: Double?
}

/// The library kept on this phone (decision 1107): items, highlights and notes as the API last gave
/// them, with the member's own changes that wait made on top; the texts to read without a
/// connection; and those changes, in the order they were made.
final class Kept {
    private let database: Database
    /// The change that is on its way: it is neither replaced nor sent again meanwhile.
    var sending: Int?

    /// How many texts are kept: the newest of Reading are read ahead, and the last opened stay.
    static let textsAhead = 100
    static let texts = 500

    private static let library = ["items", "highlights", "notes", "texts"]
    private static let schema = 1

    init(path: String, build: String = Kept.build) throws {
        database = try Database(path: path)
        let version = try database.rows("PRAGMA user_version") { $0.whole(0) }.first ?? 0
        try database.together {
            if version != Self.schema {
                // The library is read again; the member's changes are nowhere else, and stay.
                for table in Self.library { try database.script("DROP TABLE IF EXISTS \(table)") }
            }
            try database.script(
                """
                CREATE TABLE IF NOT EXISTS items (
                  id TEXT PRIMARY KEY, shelf TEXT NOT NULL, created REAL NOT NULL,
                  words TEXT NOT NULL, json BLOB NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
                  round INTEGER NOT NULL);
                CREATE INDEX IF NOT EXISTS items_created ON items(created DESC, id);
                CREATE INDEX IF NOT EXISTS items_shelf ON items(shelf, created DESC, id);
                CREATE TABLE IF NOT EXISTS highlights (
                  id TEXT PRIMARY KEY, item TEXT NOT NULL, words TEXT NOT NULL,
                  json BLOB NOT NULL, round INTEGER NOT NULL);
                CREATE INDEX IF NOT EXISTS highlights_item ON highlights(item);
                CREATE TABLE IF NOT EXISTS notes (
                  id TEXT PRIMARY KEY, item TEXT NOT NULL, target TEXT NOT NULL,
                  words TEXT NOT NULL, json BLOB NOT NULL, round INTEGER NOT NULL);
                CREATE INDEX IF NOT EXISTS notes_item ON notes(item);
                CREATE TABLE IF NOT EXISTS texts (
                  item TEXT PRIMARY KEY, version REAL NOT NULL, held REAL, json BLOB,
                  enrichment BLOB, used REAL NOT NULL DEFAULT 0);
                CREATE TABLE IF NOT EXISTS queue (
                  place INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, kind TEXT,
                  item TEXT NOT NULL, json BLOB NOT NULL, made REAL NOT NULL,
                  failures INTEGER NOT NULL DEFAULT 0, failed REAL);
                CREATE TABLE IF NOT EXISTS ids (phone TEXT PRIMARY KEY, api TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS facts (name TEXT PRIMARY KEY, value BLOB NOT NULL);
                PRAGMA user_version = \(Self.schema);
                """)
            // Another version of the app may read more of an item than the one that kept it did: the
            // library is read again from the start, over what is here.
            if version != Self.schema || fact("build", as: String.self) != build {
                try set("cursor", to: nil as String?)
                try set("build", to: build)
            }
            // What was deleted could be brought back until the app was closed.
            try database.script(
                """
                DELETE FROM items WHERE deleted = 1 AND id NOT IN (SELECT item FROM queue);
                DELETE FROM highlights WHERE item NOT IN (SELECT id FROM items);
                DELETE FROM notes WHERE item <> '' AND item NOT IN (SELECT id FROM items);
                DELETE FROM texts WHERE item NOT IN (SELECT id FROM items);
                """)
            if try database.rows("SELECT COUNT(*) FROM queue", read: { $0.whole(0) }) == [0] {
                try database.script("DELETE FROM ids")
            }
        }
    }

    static var build: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
    }

    /// The one of this app: in no backup, since it is the API's to give again. One that is damaged
    /// is made anew, and when the phone lets none be kept the app works on one in memory.
    static func open() -> Kept {
        let folder = URL.applicationSupportDirectory.appending(path: "Library")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var place = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? place.setResourceValues(values)
        return open(folder.appending(path: "library.sqlite"))
    }

    static func open(_ file: URL) -> Kept {
        let path = file.path(percentEncoded: false)
        do {
            return try Kept(path: path)
        } catch let fault as Database.Fault where fault.isDamaged {
            for end in ["", "-wal", "-shm"] { try? FileManager.default.removeItem(atPath: path + end) }
            return (try? Kept(path: path)) ?? inMemory()
        } catch {
            return inMemory()
        }
    }

    static func inMemory() -> Kept {
        do { return try Kept(path: ":memory:") } catch { fatalError("no database: \(error)") }
    }

    // MARK: Whose it is, and how far it was read

    var me: Me? { fact("me", as: Me.self) }
    var cursor: String? { fact("cursor", as: String.self) }
    /// The whole library was read once: an empty shelf is then an empty shelf.
    var isWhole: Bool { fact("whole", as: Bool.self) ?? false }
    private var round: Int { fact("round", as: Int.self) ?? 0 }

    /// Says whose library this is. Another member's is deleted, with what they changed.
    func belong(to me: Me) throws {
        try database.together {
            if self.me?.id != me.id { try clear() }
            try set("me", to: me)
        }
    }

    /// Deletes all of it.
    func clear() throws {
        try database.together {
            for table in Self.library + ["queue", "ids", "facts"] {
                try database.script("DELETE FROM \(table)")
            }
            try set("build", to: Self.build)
        }
        // What was deleted is also gone from the file.
        try? database.script("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);")
    }

    /// Deletes the library and leaves the changes that wait, for the same member to sign in again.
    func clearLibrary() throws {
        try database.together {
            for table in Self.library { try database.script("DELETE FROM \(table)") }
            for name in ["cursor", "whole", "upNext"] {
                try database.run("DELETE FROM facts WHERE name = ?", .text(name))
            }
        }
        try? database.script("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);")
    }

    // MARK: What the API said

    /// Takes a page: things as they are now, over what was here, under what waits to be sent.
    func take(_ page: SyncPage) throws {
        try database.together {
            if page.first { try set("round", to: round + 1) }
            let round = self.round
            for item in page.items { try put(item, round) }
            for highlight in page.highlights { try put(highlight, round) }
            for note in page.notes { try put(note, round) }
            for text in page.texts {
                try database.run(
                    """
                    INSERT INTO texts (item, version) VALUES (?, ?)
                    ON CONFLICT (item) DO UPDATE SET version = excluded.version
                    """, .text(text.itemId), .number(text.updatedAt))
            }
            for gone in page.gone {
                switch gone.entity {
                case "item":
                    // Undo may still bring it back.
                    try database.run("UPDATE items SET deleted = 1 WHERE id = ?", .text(gone.id))
                case "highlight":
                    try database.run("DELETE FROM highlights WHERE id = ?", .text(gone.id))
                case "note": try database.run("DELETE FROM notes WHERE id = ?", .text(gone.id))
                default: break
                }
            }
            if page.last {
                // What the whole library did not name is in it no more.
                for table in ["items", "highlights", "notes"] {
                    try database.run("DELETE FROM \(table) WHERE round <> ?", .whole(round))
                }
                try set("whole", to: true)
            }
            try set("cursor", to: page.cursor)
            try replay()
        }
    }

    private func put(_ item: Item, _ round: Int) throws {
        try database.run(
            "INSERT OR REPLACE INTO items (id, shelf, created, words, json, round) VALUES (?, ?, ?, ?, ?, ?)",
            .text(item.id), .text(item.shelf.rawValue), .number(item.createdAt),
            .text(Self.folded([item.title, item.author, item.site, item.url])),
            .data(try Self.json(item)), .whole(round))
    }

    private func put(_ highlight: Highlight, _ round: Int) throws {
        try database.run(
            "INSERT OR REPLACE INTO highlights (id, item, words, json, round) VALUES (?, ?, ?, ?, ?)",
            .text(highlight.id), .text(highlight.itemId),
            .text(Self.folded([highlight.quote, highlight.capture?.description])),
            .data(try Self.json(highlight)), .whole(round))
    }

    private func put(_ note: Note, _ round: Int) throws {
        try database.run(
            "INSERT OR REPLACE INTO notes (id, item, target, words, json, round) VALUES (?, ?, ?, ?, ?, ?)",
            .text(note.id), .text(note.itemId ?? ""), .text(note.targetId),
            .text(Self.folded([note.body])), .data(try Self.json(note)), .whole(round))
    }

    // MARK: The member's changes

    /// Makes a change here and puts it in the queue: both, or neither.
    func add(_ edit: Edit) throws {
        try database.together {
            if let kind = edit.replaces {
                try database.run(
                    "DELETE FROM queue WHERE kind = ? AND item = ? AND place <> ?",
                    .text(kind), .text(edit.item), .whole(sending ?? 0))
            }
            let made = milliseconds()
            try database.run(
                "INSERT INTO queue (key, kind, item, json, made) VALUES (?, ?, ?, ?, ?)",
                .text(UUID().uuidString), .text(edit.replaces), .text(edit.item),
                .data(try Self.json(edit)), .number(made))
            try make(edit, made)
        }
    }

    /// The changes that wait, the oldest first.
    func waiting(limit: Int = -1) -> [WaitingEdit] {
        let found = try? database.rows(
            "SELECT place, key, json, made, failures, failed FROM queue ORDER BY place LIMIT ?",
            .whole(limit)
        ) { row -> WaitingEdit? in
            guard let edit = Self.read(Edit.self, row.data(2)) else { return nil }
            return WaitingEdit(
                place: row.whole(0), key: row.text(1), edit: edit, made: row.number(3),
                failures: row.whole(4), firstFailedAt: row.isNull(5) ? nil : row.number(5))
        }
        return (found ?? []).compactMap { $0 }
    }

    /// The change was made: what the API answered is what is so, under what still waits.
    func settle(_ waiting: WaitingEdit, _ answer: Settled) throws {
        try database.together {
            try leave(waiting)
            let round = self.round
            switch answer {
            case .item(let item): try put(item, round)
            case .highlight(let highlight):
                try rename(waiting.edit.made, highlight.id)
                try put(highlight, round)
            case .note(let note):
                try rename(waiting.edit.made, note.id)
                try put(note, round)
            case .nothing: break
            }
            try replay()
        }
    }

    /// The change will never be made: it goes, with those on what it would have created, and says
    /// what the member is told. What it changed here is put right by reading the library again.
    func drop(_ waiting: WaitingEdit) throws -> String {
        var words = waiting.edit.refusal
        try database.together {
            try leave(waiting)
            if let made = waiting.edit.made {
                for later in self.waiting() where later.edit.isOn(made) {
                    // Of a highlight with a note, the note is what the member would miss most.
                    if case .addNote = later.edit { words = later.edit.refusal }
                    try leave(later)
                }
                try database.run("DELETE FROM highlights WHERE id = ?", .text(made))
                try database.run(
                    "DELETE FROM notes WHERE id = ? OR target = ?", .text(made), .text(made))
            }
            try set("cursor", to: nil as String?)
        }
        return words
    }

    /// The API could not make the change now.
    func failed(_ waiting: WaitingEdit) throws {
        try database.run(
            "UPDATE queue SET failures = failures + 1, failed = COALESCE(failed, ?) WHERE place = ?",
            .number(milliseconds()), .whole(waiting.place))
    }

    private func leave(_ waiting: WaitingEdit) throws {
        try database.run("DELETE FROM queue WHERE place = ?", .whole(waiting.place))
    }

    /// The API's id for something this phone made; the id itself when it made it or none came yet.
    func real(_ id: String) -> String {
        (try? database.rows("SELECT api FROM ids WHERE phone = ?", .text(id)) { $0.text(0) })?.first
            ?? id
    }

    private func rename(_ phone: String?, _ api: String) throws {
        guard let phone, phone != api else { return }
        try database.run("INSERT OR REPLACE INTO ids (phone, api) VALUES (?, ?)", .text(phone), .text(api))
        try database.run("DELETE FROM highlights WHERE id = ?", .text(phone))
        try database.run("DELETE FROM notes WHERE id = ?", .text(phone))
        for var note in try all(Note.self, "SELECT json FROM notes WHERE target = ?", .text(phone)) {
            note.targetId = api
            try put(note, round)
        }
        for later in waiting() where later.edit.isOn(phone) {
            try database.run(
                "UPDATE queue SET json = ? WHERE place = ?",
                .data(try Self.json(later.edit.renamed(phone, api))), .whole(later.place))
        }
    }

    /// Makes what waits once more, over what the API just said.
    private func replay() throws {
        for waiting in waiting() { try make(waiting.edit, waiting.made) }
    }

    /// What a change does here. Made twice, it does the same.
    private func make(_ edit: Edit, _ made: Double) throws {
        let round = self.round
        switch edit {
        case .move(let id, let shelf):
            try change(id) { item in
                item.shelf = shelf
                item.shelfChangedAt = made
                item.shelfChangedBy = .owner
                item.resurfaced = false
            }
        case .delete(let id):
            try database.run("UPDATE items SET deleted = 1 WHERE id = ?", .text(id))
        case .restore(let id):
            try database.run("UPDATE items SET deleted = 0 WHERE id = ?", .text(id))
        case .opened(let id):
            // The Librarian brought it back, and it was taken up (decision 207).
            guard let item = self.item(id), item.resurfaced else { return }
            try change(id) { item in
                item.shelf = .reading
                item.resurfaced = false
            }
        case .place(let id, let offset, let fraction):
            try change(id) { item in
                item.readingOffset = offset
                item.readingFraction = fraction
                if fraction >= 0.97 {
                    item.progress = .finished
                } else if fraction > 0 || offset > 0, item.progress == .unread {
                    item.progress = .inProgress
                }
            }
        case .highlight(let id, let item, let selection):
            try put(
                Highlight(
                    id: id, itemId: item, kind: .text, quote: selection.quote,
                    prefix: selection.prefix, suffix: selection.suffix,
                    position: selection.position, time: nil, rects: nil, capture: nil,
                    createdAt: made, updatedAt: made), round)
        case .removeHighlight(let id, _):
            try database.run("DELETE FROM highlights WHERE id = ?", .text(id))
            try database.run("DELETE FROM notes WHERE target = ?", .text(id))
        case .addNote(let id, let highlight, let item, let body):
            try database.run("DELETE FROM notes WHERE target = ?", .text(highlight))
            try put(
                Note(
                    id: id, itemId: item, targetType: .highlight, targetId: highlight, body: body,
                    createdAt: made, updatedAt: made), round)
        case .editNote(let id, _, let body):
            for var note in try all(Note.self, "SELECT json FROM notes WHERE id = ?", .text(id)) {
                note.body = body
                note.updatedAt = made
                try put(note, round)
            }
        case .removeNote(let id, _):
            try database.run("DELETE FROM notes WHERE id = ?", .text(id))
        }
    }

    private func change(_ id: String, _ how: (inout Item) -> Void) throws {
        guard var item = try all(Item.self, "SELECT json FROM items WHERE id = ?", .text(id)).first
        else { return }
        how(&item)
        try database.run(
            "UPDATE items SET shelf = ?, json = ? WHERE id = ?",
            .text(item.shelf.rawValue), .data(try Self.json(item)), .text(id))
    }

    // MARK: Reading it

    /// One shelf, or all of them, the newest save first.
    func items(_ shelf: Shelf? = nil, limit: Int) -> [Item] {
        if let shelf {
            return found(
                Item.self,
                "SELECT json FROM items WHERE shelf = ? AND deleted = 0 ORDER BY created DESC, id LIMIT ?",
                .text(shelf.rawValue), .whole(limit))
        }
        return found(
            Item.self, "SELECT json FROM items WHERE deleted = 0 ORDER BY created DESC, id LIMIT ?",
            .whole(limit))
    }

    func item(_ id: String) -> Item? {
        found(Item.self, "SELECT json FROM items WHERE id = ? AND deleted = 0", .text(id)).first
    }

    /// In the order they are read; those whose place was lost come last.
    func highlights(_ item: String) -> [Highlight] {
        found(Highlight.self, "SELECT json FROM highlights WHERE item = ?", .text(item))
            .sorted {
                ($0.position?.start ?? .max, $0.createdAt) < ($1.position?.start ?? .max, $1.createdAt)
            }
    }

    func notes(_ item: String) -> [Note] {
        found(Note.self, "SELECT json FROM notes WHERE item = ?", .text(item))
            .sorted { $0.createdAt < $1.createdAt }
    }

    /// Up next as it was last read, without what left it since.
    var upNext: [UpNextEntry] {
        get {
            (fact("upNext", as: [UpNextEntry].self) ?? []).compactMap { entry in
                guard let item = self.item(entry.item.id), item.shelf == .reading || item.resurfaced
                else { return nil }
                return UpNextEntry(rank: entry.rank, reason: entry.reason, item: item)
            }
        }
        set { try? set("upNext", to: newValue) }
    }

    /// What holds every one of these words, without regard for capitals and accents.
    func search(_ words: String, limit: Int = 50) -> [SearchResult] {
        let asked = Self.folded([words]).split(separator: " ").map(String.init)
        guard !asked.isEmpty else { return [] }
        let highlights = matching(Highlight.self, "highlights", asked, limit).compactMap {
            highlight in
            result(.highlight, highlight.id, highlight.itemId, highlight.quote)
        }
        let notes = matching(Note.self, "notes", asked, limit).compactMap { note in
            result(.note, note.id, note.itemId ?? "", note.body)
        }
        let items = matching(Item.self, "items", asked, limit).compactMap { item in
            result(.item, item.id, item.id, item.meta(showsShelf: true))
        }
        return items + highlights + notes
    }

    private func matching<Thing: Decodable>(
        _ type: Thing.Type, _ table: String, _ words: [String], _ limit: Int
    ) -> [Thing] {
        // The first word finds them, and the others are looked for in what it found.
        let rows = try? database.rows(
            "SELECT words, json FROM \(table) WHERE instr(words, ?) > 0 ORDER BY rowid DESC",
            .text(words[0])
        ) { row -> Thing? in
            let text = row.text(0)
            guard words.allSatisfy({ text.contains($0) }) else { return nil }
            return Self.read(type, row.data(1))
        }
        return Array((rows ?? []).compactMap { $0 }.prefix(limit))
    }

    private func result(_ kind: SearchKind, _ id: String, _ item: String, _ snippet: String)
        -> SearchResult?
    {
        guard let item = self.item(item) else { return nil }
        return SearchResult(
            kind: kind, id: id, itemId: item.id, title: item.name, snippet: snippet, pageKind: nil,
            matchedBy: [], score: 0, withheld: nil)
    }

    // MARK: Texts

    /// An item's text as it is kept, and whether it is the one the API has now.
    func text(_ item: String) -> (json: Data, isCurrent: Bool)? {
        (try? database.rows(
            "SELECT json, held = version FROM texts WHERE item = ? AND json IS NOT NULL", .text(item)
        ) { (json: $0.data(0), isCurrent: $0.whole(1) == 1) })?.first
    }

    /// When the text the API has now was written, as far as is known here.
    func version(_ item: String) -> Double? {
        (try? database.rows("SELECT version FROM texts WHERE item = ?", .text(item)) { $0.number(0) })?
            .first
    }

    /// Keeps a text that was asked for when `version` was the one the API had.
    func keep(text: Data, of item: String, version: Double) throws {
        try database.together {
            try database.run(
                "UPDATE texts SET json = ?, held = ?, used = ? WHERE item = ?",
                .data(text), .number(version), .number(milliseconds()), .text(item))
            try database.run(
                """
                UPDATE texts SET json = NULL, held = NULL, enrichment = NULL WHERE item IN (
                  SELECT item FROM texts WHERE json IS NOT NULL ORDER BY used DESC LIMIT -1 OFFSET ?)
                """, .whole(Self.texts))
        }
    }

    func used(_ item: String) {
        try? database.run(
            "UPDATE texts SET used = ? WHERE item = ?", .number(milliseconds()), .text(item))
    }

    func enrichment(_ item: String) -> ItemEnrichment? {
        found(
            ItemEnrichment.self,
            "SELECT enrichment FROM texts WHERE item = ? AND enrichment IS NOT NULL", .text(item)
        ).first
    }

    func keep(_ enrichment: ItemEnrichment, of item: String) throws {
        // With a text only: without one there is nothing to read it beside.
        try database.run(
            "UPDATE texts SET enrichment = ? WHERE item = ? AND json IS NOT NULL",
            .data(try Self.json(enrichment)), .text(item))
    }

    // MARK: Between Swift and the tables

    private func found<Thing: Decodable>(
        _ type: Thing.Type, _ sql: String, _ values: Database.Value...
    ) -> [Thing] {
        (try? ask(type, sql, values)) ?? []
    }

    private func all<Thing: Decodable>(
        _ type: Thing.Type, _ sql: String, _ values: Database.Value...
    ) throws -> [Thing] {
        try ask(type, sql, values)
    }

    private func ask<Thing: Decodable>(
        _ type: Thing.Type, _ sql: String, _ values: [Database.Value]
    ) throws -> [Thing] {
        try database.ask(sql, values) { Self.read(type, $0.data(0)) }.compactMap { $0 }
    }

    private func fact<Fact: Decodable>(_ name: String, as type: Fact.Type) -> Fact? {
        found(type, "SELECT value FROM facts WHERE name = ?", .text(name)).first
    }

    private func set(_ name: String, to value: (some Encodable)?) throws {
        guard let value else {
            try database.run("DELETE FROM facts WHERE name = ?", .text(name))
            return
        }
        try database.run(
            "INSERT OR REPLACE INTO facts (name, value) VALUES (?, ?)",
            .text(name), .data(try Self.json(value)))
    }

    private static func json(_ value: some Encodable) throws -> Data {
        try JSONEncoder().encode(value)
    }

    private static func read<Thing: Decodable>(_ type: Thing.Type, _ data: Data) -> Thing? {
        try? JSONDecoder().decode(type, from: data)
    }

    private static func folded(_ words: [String?]) -> String {
        words.compactMap { $0 }.joined(separator: " ")
            .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }
}
