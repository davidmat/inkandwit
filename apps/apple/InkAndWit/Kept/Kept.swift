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

/// The library kept on this phone (decision 1107): items, highlights, notes, sources and entries as
/// the API last gave them, with the member's own changes that wait made on top; the texts to read without a
/// connection; and those changes, in the order they were made.
final class Kept {
    /// Replaced when the file it is in had to be made anew (`Rescue.swift`).
    private(set) var database: Database
    /// The file it belongs in. None for the tests and the demo library.
    private(set) var file: URL?
    /// The phone did not let the file be opened: what is here is gone when the app ends.
    private(set) var isHomeless = false
    /// The member signed out meanwhile, which the file does not know yet.
    private var isOwedClearing: Clearing?
    /// What went wrong with the file since the app was opened. `Faults` is told too.
    private(set) var faults: [KeptFault] = []
    /// A change that waited could not be read out of a damaged file.
    private(set) var isSomethingLost = false
    /// How often the file was made anew since the app was opened: a phone that damages each new one
    /// is not helped by another.
    private var mendings = 0
    /// The change that is on its way: it is neither replaced nor sent again meanwhile.
    var sending: Int?
    /// The drafts whose words went on in another one, by the id they had (`Settled.apart`).
    private(set) var apart: [String: String] = [:]
    /// What was read before, so a list that is read again after each change reads only what is new.
    private var seenItems = Seen<Item>()
    private var seenEntries = Seen<Entry>()

    /// How many texts are kept: the newest of Reading are read ahead, and the last opened stay.
    static let textsAhead = 100
    static let texts = 500
    /// The same for the entries of Feeds, of which the newest unread ones are read ahead.
    static let entryTexts = 300
    /// The pages of the Encyclopedia that were opened last.
    static let pages = 100

    /// What the whole library names thing by thing, so what it does not name is in it no more.
    private static let things = [
        "items", "highlights", "notes", "collections", "filed", "sources", "entries",
    ]
    private static let library = things + ["texts", "entry_texts", "lasts", "untold"]
    private static let schema = 4
    /// What brings the tables of an earlier version in step, so that the library need not be read
    /// again. From one that is not here the library is dropped.
    private static let steps = [
        2: """
        ALTER TABLE entries ADD COLUMN saved INTEGER NOT NULL DEFAULT 0;
        UPDATE entries SET saved = 1
          WHERE json_extract(CAST(json AS TEXT), '$.state') = 'saved';
        ALTER TABLE entries ADD COLUMN words TEXT NOT NULL DEFAULT '';
        ALTER TABLE items ADD COLUMN type TEXT NOT NULL DEFAULT '';
        UPDATE items SET type = COALESCE(json_extract(CAST(json AS TEXT), '$.type'), '');
        """,
        // The Collections were kept as they were last opened, and are in tables of their own now.
        3: "DELETE FROM lasts WHERE name = 'collections' OR name LIKE 'collection:%';",
    ]

    init(path: String, build: String = Kept.build) throws {
        database = try Database(path: path)
        let version = try database.rows("PRAGMA user_version") { $0.whole(0) }.first ?? 0
        try database.together {
            if Self.steps[version] != nil {
                for earlier in version..<Self.schema {
                    try database.script(Self.steps[earlier] ?? "")
                    if earlier == 2 { try foldEntries() }
                }
            } else if version != Self.schema {
                // The library is read again; the member's changes are nowhere else, and stay.
                for table in Self.library { try database.script("DROP TABLE IF EXISTS \(table)") }
            }
            try database.script(
                """
                CREATE TABLE IF NOT EXISTS items (
                  id TEXT PRIMARY KEY, shelf TEXT NOT NULL, type TEXT NOT NULL, created REAL NOT NULL,
                  words TEXT NOT NULL, json BLOB NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
                  round INTEGER NOT NULL);
                CREATE INDEX IF NOT EXISTS items_created ON items(created DESC, id);
                CREATE INDEX IF NOT EXISTS items_shelf ON items(shelf, created DESC, id);
                CREATE INDEX IF NOT EXISTS items_type ON items(type, created DESC, id);
                CREATE INDEX IF NOT EXISTS items_shelf_type ON items(shelf, type, created DESC, id);
                CREATE TABLE IF NOT EXISTS highlights (
                  id TEXT PRIMARY KEY, item TEXT NOT NULL, words TEXT NOT NULL,
                  json BLOB NOT NULL, round INTEGER NOT NULL);
                CREATE INDEX IF NOT EXISTS highlights_item ON highlights(item);
                CREATE TABLE IF NOT EXISTS notes (
                  id TEXT PRIMARY KEY, item TEXT NOT NULL, target TEXT NOT NULL,
                  words TEXT NOT NULL, json BLOB NOT NULL, round INTEGER NOT NULL);
                CREATE INDEX IF NOT EXISTS notes_item ON notes(item);
                CREATE TABLE IF NOT EXISTS collections (
                  id TEXT PRIMARY KEY, json BLOB NOT NULL, round INTEGER NOT NULL);
                -- Which items are in which Collection. What the phone put in has no id until the API
                -- says it is so.
                CREATE TABLE IF NOT EXISTS filed (
                  collection TEXT NOT NULL, item TEXT NOT NULL, id TEXT, created REAL NOT NULL,
                  round INTEGER NOT NULL, PRIMARY KEY (collection, item));
                CREATE INDEX IF NOT EXISTS filed_item ON filed(item);
                CREATE INDEX IF NOT EXISTS filed_id ON filed(id);
                CREATE TABLE IF NOT EXISTS texts (
                  item TEXT PRIMARY KEY, version REAL NOT NULL, held REAL, json BLOB,
                  enrichment BLOB, used REAL NOT NULL DEFAULT 0);
                CREATE TABLE IF NOT EXISTS sources (
                  id TEXT PRIMARY KEY, json BLOB NOT NULL, round INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS entries (
                  id TEXT PRIMARY KEY, source TEXT NOT NULL, sort REAL NOT NULL,
                  arrived REAL NOT NULL, expires REAL NOT NULL, unread INTEGER NOT NULL,
                  saved INTEGER NOT NULL, words TEXT NOT NULL, json BLOB NOT NULL, round INTEGER NOT NULL);
                CREATE INDEX IF NOT EXISTS entries_sort ON entries(sort DESC, id);
                CREATE INDEX IF NOT EXISTS entries_unread ON entries(unread, sort DESC, id);
                CREATE INDEX IF NOT EXISTS entries_source ON entries(source, sort DESC, id);
                CREATE INDEX IF NOT EXISTS entries_saved ON entries(sort DESC, id) WHERE saved = 1;
                -- All that counting the unread ones asks for, in the order it is counted in.
                CREATE INDEX IF NOT EXISTS entries_count ON entries(unread, source, expires);
                CREATE INDEX IF NOT EXISTS entries_expires ON entries(expires);
                CREATE TABLE IF NOT EXISTS entry_texts (
                  entry TEXT NOT NULL, origin TEXT NOT NULL, json BLOB NOT NULL, used REAL NOT NULL,
                  PRIMARY KEY (entry, origin));
                -- A row holds a whole text before it says when it was used: without these, finding
                -- what was opened longest ago reads every text there is.
                CREATE INDEX IF NOT EXISTS texts_used ON texts(used DESC, item)
                  WHERE json IS NOT NULL;
                CREATE INDEX IF NOT EXISTS entry_texts_used ON entry_texts(used DESC);
                CREATE TABLE IF NOT EXISTS lasts (
                  name TEXT PRIMARY KEY, json BLOB NOT NULL, used REAL NOT NULL);
                -- The items the iPhone's own search was not told of since they changed.
                CREATE TABLE IF NOT EXISTS untold (
                  place INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT NOT NULL UNIQUE);
                \(Self.telling)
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
            if version != Self.schema {
                try set("told", to: nil as String?)
                try set("filed", to: nil as String?)
            }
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
                DELETE FROM lasts WHERE name LIKE 'links:%'
                  AND substr(name, 7) NOT IN (SELECT id FROM items);
                """)
            try sweepEntries()
            if try database.rows("SELECT COUNT(*) FROM queue", read: { $0.whole(0) }) == [0] {
                try database.script("DELETE FROM ids")
            }
        }
    }

    /// Whatever changes a row that the iPhone's own search knows something of says so.
    private static let telling = [
        ("items", "INSERT", "NEW.id", ""), ("items", "UPDATE", "NEW.id", ""),
        ("items", "DELETE", "OLD.id", ""), ("highlights", "INSERT", "NEW.item", ""),
        ("highlights", "UPDATE", "NEW.item", ""), ("highlights", "DELETE", "OLD.item", ""),
        ("texts", "UPDATE OF enrichment", "NEW.item", "WHEN NEW.enrichment IS NOT NULL"),
    ].map { table, change, item, when in
        """
        CREATE TRIGGER IF NOT EXISTS untold_\(table)_\(change.prefix(6)) AFTER \(change) ON \(table) \(when)
        BEGIN INSERT OR REPLACE INTO untold (item) VALUES (\(item)); END;
        """
    }.joined(separator: "\n")

    static var build: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
    }

    /// The one of this app: in no backup, since it is the API's to give again.
    static func open() -> Kept {
        open(URL.applicationSupportDirectory.appending(path: "Library/library.sqlite"))
    }

    /// The library in this file. Out of a damaged one the changes that wait are saved into a new
    /// one; while the phone lets none be opened the app works on one in memory, and says so.
    static func open(_ file: URL) -> Kept {
        let kept: Kept
        do {
            kept = try inFile(file)
        } catch {
            kept = inMemory()
            kept.isInMemory(error)
        }
        kept.file = file
        return kept
    }

    private static func inFile(_ file: URL) throws -> Kept {
        var folder = file.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        let path = file.path(percentEncoded: false)
        let kept: Kept
        do {
            kept = try Kept(path: path)
        } catch let fault as Database.Fault where fault.isOfTheFile {
            try Left.setAside(file)
            kept = try Kept(path: path)
        }
        // Also one that was set aside before, when there was no room for what it held.
        kept.faults = Left.setAside(beside: file).compactMap { aside in
            let left = Left(damaged: aside)
            guard let saved = try? kept.take(left) else { return nil }
            Left.delete(aside)
            // What another member left is theirs, and goes unsaid.
            let isAll = left.isAll && (saved == left.edits.count || left.me != nil)
            kept.isSomethingLost = kept.isSomethingLost || !isAll
            Faults.shared.note(.library(.anew))
            return .damaged(saved: saved, isAll: isAll)
        }
        return kept
    }

    /// Tries the file once more, for a library that is in memory because it could not be opened.
    /// What was done meanwhile and not sent goes into it. True when the library is in its file.
    func comeBack() -> Bool {
        guard isHomeless, let file else { return true }
        guard let found = try? Self.inFile(file) else { return false }
        do {
            switch isOwedClearing {
            case .all: try found.clear()
            case .library: try found.clearLibrary()
            case nil: break
            }
            if let me, me.id != found.me?.id { try found.belong(to: me) }
            try found.take(Left(database))
        } catch {
            return false
        }
        isHomeless = false
        isOwedClearing = nil
        move(into: found)
        return true
    }

    /// The file turned out to be damaged while it was in use: it is made anew, with the changes that
    /// wait. False when that did not help, or was no reason.
    func mend(_ error: Error) -> Bool {
        guard let file, !isHomeless, (error as? Database.Fault)?.isDamaged == true, mendings < 2
        else { return false }
        mendings += 1
        // Closed first: nothing more is written to it.
        database = Self.inMemory().database
        let found: Kept
        do {
            try Left.setAside(file)
            found = try Self.inFile(file)
        } catch {
            isInMemory(error)
            forgetSeen()
            return true
        }
        move(into: found)
        return true
    }

    private func move(into found: Kept) {
        database = found.database
        faults += found.faults
        isSomethingLost = isSomethingLost || found.isSomethingLost
        forgetSeen()
    }

    private func isInMemory(_ why: Error) {
        isHomeless = true
        faults.append(.notOpened(code: (why as? Database.Fault)?.code ?? 0))
        Faults.shared.note(.library(.memory))
    }

    private enum Clearing { case library, all }

    /// The member's library leaves the phone while its file cannot be opened: the file is deleted
    /// when that can be, and otherwise emptied before it is used again.
    private func owe(_ clearing: Clearing) {
        if clearing == .all, let file { Left.setAside(beside: file).forEach(Left.delete) }
        guard isHomeless else { return }
        if isOwedClearing != .all { isOwedClearing = clearing }
        if clearing == .all, let file { Left.delete(file) }
    }

    static func inMemory() -> Kept {
        do { return try Kept(path: ":memory:") } catch { fatalError("no database: \(error)") }
    }

    // MARK: Whose it is, and how far it was read

    var me: Me? { fact("me", as: Me.self) }
    var cursor: String? { fact("cursor", as: String.self) }
    /// The whole library was read once: an empty shelf is then an empty shelf.
    var isWhole: Bool { fact("whole", as: Bool.self) ?? false }
    var round: Int { fact("round", as: Int.self) ?? 0 }

    /// Says whose library this is. Another member's is deleted, with what they changed.
    func belong(to me: Me) throws {
        let isOthers = self.me.map { $0.id != me.id } ?? false
        try database.together {
            if self.me?.id != me.id { try empty() }
            try set("me", to: me)
        }
        if isOthers { shrink() }
    }

    /// What was deleted is also gone from the file.
    private func shrink() { try? database.script("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);") }

    /// Lets go of what was read before: the phone asks for room, or the library leaves it.
    func forgetSeen() {
        seenItems = Seen()
        seenEntries = Seen()
    }

    /// Deletes all of it.
    func clear() throws {
        owe(.all)
        try empty()
        shrink()
    }

    private func empty() throws {
        forgetSeen()
        try database.together {
            for table in Self.library + ["queue", "ids", "facts"] {
                try database.script("DELETE FROM \(table)")
            }
            try set("build", to: Self.build)
        }
    }

    /// Deletes the library and leaves the changes that wait, for the same member to sign in again.
    func clearLibrary() throws {
        forgetSeen()
        owe(.library)
        try database.together {
            for table in Self.library { try database.script("DELETE FROM \(table)") }
            for name in ["cursor", "whole", "filed", "upNext", "told", "toldPages", "toldPagesAt"] {
                try database.run("DELETE FROM facts WHERE name = ?", .text(name))
            }
        }
        shrink()
    }

    // MARK: What the API said

    /// Takes a page: things as they are now, over what was here, under what waits to be sent.
    func take(_ page: SyncPage) throws { try take(WrittenPage(page)) }

    func take(_ written: WrittenPage) throws {
        let page = written.page
        try database.together {
            if page.first { try set("round", to: round + 1) }
            let round = self.round
            for item in written.items { try put(item, round) }
            for highlight in written.highlights { try put(highlight, round) }
            for note in written.notes { try put(note, round) }
            for collection in page.collections { try put(collection, round) }
            for filed in page.collectionItems { try put(filed, round) }
            for source in page.sources { try put(source, round) }
            for entry in written.entries { try put(entry, round) }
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
                    try set("hasDeleted", to: true)
                case "highlight":
                    try database.run("DELETE FROM highlights WHERE id = ?", .text(gone.id))
                case "note": try database.run("DELETE FROM notes WHERE id = ?", .text(gone.id))
                case "collection": try remove(collection: gone.id)
                case "collection_item":
                    try database.run("DELETE FROM filed WHERE id = ?", .text(gone.id))
                case "source": try removeSource(gone.id)
                case "entry": try database.run("DELETE FROM entries WHERE id = ?", .text(gone.id))
                default: break
                }
            }
            if page.last {
                // What the whole library did not name is in it no more.
                for table in Self.things {
                    try database.run("DELETE FROM \(table) WHERE round <> ?", .whole(round))
                }
                try set("whole", to: true)
                try set("filed", to: true)
            }
            // All that was sent is named by now: what the phone put in a Collection and the API did
            // not, because it was taken out elsewhere since, is not in it.
            if !page.more { try database.script("DELETE FROM filed WHERE id IS NULL") }
            try set("cursor", to: page.cursor)
            try replay()
            try sweepEntries()
        }
    }

    private func put(_ item: Item, _ round: Int) throws { try put(Written(item), round) }
    private func put(_ highlight: Highlight, _ round: Int) throws {
        try put(Written(highlight), round)
    }
    private func put(_ note: Note, _ round: Int) throws { try put(Written(note), round) }
    private func put(_ entry: Entry, _ round: Int) throws { try put(Written(entry), round) }

    private func put(_ written: Written<Item>, _ round: Int) throws {
        let item = written.thing
        try database.run(
            """
            INSERT OR REPLACE INTO items (id, shelf, type, created, words, json, round)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            .text(item.id), .text(item.shelf.rawValue), .text(item.type.rawValue),
            .number(item.createdAt),
            .text(written.words), .data(written.json), .whole(round))
    }

    private func put(_ written: Written<Highlight>, _ round: Int) throws {
        let highlight = written.thing
        try database.run(
            "INSERT OR REPLACE INTO highlights (id, item, words, json, round) VALUES (?, ?, ?, ?, ?)",
            .text(highlight.id), .text(highlight.itemId),
            .text(written.words), .data(written.json), .whole(round))
    }

    private func put(_ written: Written<Note>, _ round: Int) throws {
        let note = written.thing
        try database.run(
            "INSERT OR REPLACE INTO notes (id, item, target, words, json, round) VALUES (?, ?, ?, ?, ?, ?)",
            .text(note.id), .text(note.itemId ?? ""), .text(note.targetId),
            .text(written.words), .data(written.json), .whole(round))
    }

    private func put(_ source: SyncSource, _ round: Int) throws {
        try database.run(
            "INSERT OR REPLACE INTO sources (id, json, round) VALUES (?, ?, ?)",
            .text(source.id), .data(try Self.json(source)), .whole(round))
    }

    private func put(_ written: Written<Entry>, _ round: Int) throws {
        let entry = written.thing
        // The API's own order: by its day, or by when it arrived when its day is still to come.
        let day = entry.publishedAt ?? entry.createdAt
        try database.run(
            """
            INSERT OR REPLACE INTO entries (id, source, sort, arrived, expires, unread, saved, words, json, round)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            .text(entry.id), .text(entry.sourceId), .number(min(day, entry.createdAt)),
            .number(entry.createdAt), .number(entry.expiresAt),
            .whole(entry.readAt == nil ? 1 : 0), .whole(entry.state == .saved ? 1 : 0),
            .text(written.words), .data(written.json), .whole(round))
    }

    /// What the member unsubscribed from, with its entries.
    func removeSource(_ id: String) throws {
        try database.together {
            try database.run("DELETE FROM sources WHERE id = ?", .text(id))
            try database.run("DELETE FROM entries WHERE source = ?", .text(id))
            try database.script(Self.sweepTexts)
        }
    }

    /// Takes one that was just subscribed to, before the change log says so.
    func add(_ source: SyncSource) throws { try put(source, round) }

    /// The words of entries from before they had any: SQLite cannot fold them itself.
    private func foldEntries() throws {
        let named = try database.rows(
            """
            SELECT id, COALESCE(json_extract(CAST(json AS TEXT), '$.title'),
              json_extract(CAST(json AS TEXT), '$.summary'), '') FROM entries
            """
        ) { ($0.text(0), $0.text(1)) }
        for (id, name) in named {
            try database.run(
                "UPDATE entries SET words = ? WHERE id = ?", .text(Self.folded([name])), .text(id))
        }
    }

    /// Entries leave Feeds by themselves, which the API does not say again.
    private func sweepEntries() throws {
        try database.run("DELETE FROM entries WHERE expires <= ?", .number(milliseconds()))
        try database.script(Self.sweepTexts)
    }

    private static let sweepTexts =
        "DELETE FROM entry_texts WHERE entry NOT IN (SELECT id FROM entries)"

    // MARK: The member's changes

    /// Makes a change here and puts it in the queue: both, or neither.
    func add(_ edit: Edit) throws {
        try database.together {
            if let kind = edit.replaces {
                // A draft's words that were sent and not answered may have been taken: they are sent
                // again under the same key, or the ones after them would seem written on an old version.
                var held = sending ?? 0
                if case .draft = edit { held = fact("tried", as: Int.self) ?? held }
                try database.run(
                    "DELETE FROM queue WHERE kind = ? AND item = ? AND place <> ?",
                    .text(kind), .text(edit.item), .whole(held))
            }
            let made = milliseconds()
            try database.run(
                "INSERT INTO queue (key, kind, item, json, made) VALUES (?, ?, ?, ?, ?)",
                .text(UUID().uuidString), .text(edit.replaces), .text(edit.item),
                .data(try Self.json(edit)), .number(made))
            try make(edit, made)
        }
    }

    /// The changes that wait, the oldest first. One this version cannot read holds up no other.
    func waiting() -> [WaitingEdit] { waiting("ORDER BY place") }

    /// Those on one item, entry or draft, with the ones that are about many.
    func waiting(on item: String) -> [WaitingEdit] {
        waiting("WHERE item IN (?, '') ORDER BY place", .text(item))
    }

    /// The one to send now. The others are not read: with pictures in them they are large.
    func next() -> WaitingEdit? {
        var place = 0
        while let row = try? database.rows(
            "SELECT MIN(place) FROM queue WHERE place > ?", .whole(place),
            read: { $0.isNull(0) ? nil : $0.whole(0) }
        ).first, let found = row {
            if let waiting = waiting("WHERE place = ?", .whole(found)).first { return waiting }
            place = found
        }
        return nil
    }

    private func waiting(_ which: String, _ values: Database.Value...) -> [WaitingEdit] {
        let found = try? database.ask(
            "SELECT place, key, json, made, failures, failed FROM queue \(which)", values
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
            case .entry(let entry):
                // One that left the phone meanwhile, with its source, stays away.
                if try has(entry.id) { try put(entry, round) }
            case .draft(let draft): try settle(draft, of: waiting.edit.item)
            case .apart(let draft, let theirs):
                let before = waiting.edit.item
                try keep(DraftList(drafts: (drafts ?? []).compactMap {
                    $0.id == before ? theirs : $0
                }), as: "drafts")
                try settle(draft, of: before)
                apart[before] = draft.id
            case .collection(let collection):
                try rename(waiting.edit.made, collection.id)
                // One that was removed here meanwhile is made once more below, and removed again.
                try put(collection, round)
            case .nothing: break
            }
            // An answer says something of one thing, so only what waits on that is made again:
            // after a day offline, all of it for each answer would be a long wait.
            let later = self.waiting(on: real(waiting.edit.item))
            // One that is about many would undo what was changed after it: then all, in their order.
            var takesAll = later.contains { $0.edit.item.isEmpty }
            if case .apart = answer { takesAll = true }
            for later in takesAll ? self.waiting() : later { try make(later.edit, later.made) }
        }
    }

    /// The words of a draft are on their way: they stay in the queue until they are answered.
    func isTried(_ waiting: WaitingEdit) throws {
        if case .draft = waiting.edit { try set("tried", to: waiting.place) }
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
                try remove(collection: made)
            }
            try set("cursor", to: nil as String?)
        }
        return words
    }

    /// The Collection it changes was removed elsewhere: it goes, with all else that waits for the
    /// same one, so the member is told once.
    func drop(_ waiting: WaitingEdit, goneCollection id: String) throws {
        try database.together {
            try leave(waiting)
            for later in self.waiting() where later.edit.isOn(id) { try leave(later) }
            try remove(collection: id)
        }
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
        try rename(collection: phone, api)
        for later in waiting() where later.edit.isOn(phone) {
            let edit = later.edit.renamed(phone, api)
            try database.run(
                "UPDATE queue SET json = ?, kind = ?, item = ? WHERE place = ?",
                .data(try Self.json(edit)), .text(edit.replaces), .text(edit.item), .whole(later.place))
        }
    }

    /// Makes what waits once more, over what the API just said.
    func replay() throws {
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
        case .hold(let id, let held, let isOn):
            try change(id) { item in
                switch held {
                case .publication: item.notForPublication = isOn
                case .processing: item.doNotProcess = isOn
                }
            }
        case .delete(let id):
            try database.run("UPDATE items SET deleted = 1 WHERE id = ?", .text(id))
            try set("hasDeleted", to: true)
        case .restore(let id):
            try database.run("UPDATE items SET deleted = 0 WHERE id = ?", .text(id))
        case .opened(let id):
            // The Librarian brought it back, and it was taken up (decision 207).
            guard let item = self.item(id), item.resurfaced else { return }
            try change(id) { item in
                item.shelf = .reading
                item.resurfaced = false
            }
        case .place(let id, let offset, let fraction, let page):
            try change(id) { item in
                item.readingOffset = offset
                if let page { item.page = page }
                item.came(to: fraction, isStarted: offset > 0)
            }
        case .playing(let id, let at, let fraction):
            try change(id) { item in
                item.mediaPosition = at
                item.came(to: fraction, isStarted: at > 0)
            }
        case .heard(let id, let src, let at, _):
            try change(id) { item in
                item.mediaPlaces.removeAll { $0.src == src }
                if at > 0 { item.mediaPlaces.append(MediaPlace(src: src, at: at, setAt: made)) }
            }
        case .highlight(let id, let item, let selection):
            try put(
                Highlight(
                    id: id, itemId: item, kind: .text, quote: selection.quote,
                    prefix: selection.prefix, suffix: selection.suffix,
                    position: selection.position, time: nil, rects: nil, capture: nil,
                    createdAt: made, updatedAt: made), round)
        case .capture(let id, let item, let capture):
            try put(
                Highlight(
                    id: id, itemId: item, kind: capture.kind, quote: capture.alt ?? "", prefix: "",
                    suffix: "", position: nil, time: nil, rects: capture.rect.map { [$0] },
                    capture: HighlightCapture(
                        source: capture.source ?? capture.src, mediaType: capture.image?.mediaType,
                        at: capture.at, description: nil, descriptionStatus: .pending),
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
        case .readEntry(let id, let read):
            try changeEntries("id = ?", .text(id)) { $0.readAt = read ? $0.readAt ?? made : nil }
        case .readEntries(let source, let folder, let before):
            let places = sources.filter { place in
                (source == nil || place.id == source) && (folder == nil || place.folder == folder)
            }
            for place in places {
                try changeEntries(
                    "source = ? AND unread = 1 AND arrived <= ?", .text(place.id), .number(before)
                ) { entry in
                    // One marked unread elsewhere after this stays so: the API says the same.
                    if entry.updatedAt <= made { entry.readAt = made }
                }
            }
        case .readThese(let entries, let read):
            for id in entries {
                try changeEntries("id = ?", .text(id)) { $0.readAt = read ? $0.readAt ?? made : nil }
            }
        case .saveEntry(let id, _):
            try changeEntries("id = ?", .text(id)) { entry in
                entry.state = .saved
                entry.readAt = entry.readAt ?? made
            }
        case .draft(let id, let title, let body, let format, _):
            guard var list = drafts, let at = list.firstIndex(where: { $0.id == id }) else { return }
            list[at].title = title
            list[at].body = body
            list[at].format = format
            try keep(DraftList(drafts: list), as: "drafts")
        case .makeCollection, .renameCollection, .keepCollection, .removeCollection, .file:
            try makeFiled(edit, made)
        }
    }

    private func changeEntries(
        _ which: String, _ values: Database.Value..., how: (inout Entry) -> Void
    ) throws {
        for var entry in try ask(Entry.self, "SELECT json FROM entries WHERE \(which)", values) {
            how(&entry)
            try put(entry, round)
        }
    }

    private func has(_ entry: String) throws -> Bool {
        try !database.rows("SELECT 1 FROM entries WHERE id = ?", .text(entry)) { $0.whole(0) }.isEmpty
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

    /// Whether nothing was ever saved, or nothing is left of it.
    var isEmpty: Bool { items(limit: 1).isEmpty }

    /// Nothing was ever in it: a library whose last item was deleted is not a new member's.
    var isNew: Bool { isEmpty && fact("hasDeleted", as: Bool.self) != true }

    /// One shelf, or all of them, of one kind when it is asked for, and the oldest save first when
    /// that is.
    func items(
        _ shelf: Shelf? = nil, type: ItemType? = nil, oldestFirst: Bool = false, limit: Int
    ) -> [Item] {
        var which = "deleted = 0"
        var values: [Database.Value] = []
        if let shelf {
            which += " AND shelf = ?"
            values.append(.text(shelf.rawValue))
        }
        if let type {
            which += " AND type = ?"
            values.append(.text(type.rawValue))
        }
        let order = oldestFirst ? "created, id DESC" : "created DESC, id"
        return seen(
            \.seenItems, "SELECT id, json FROM items WHERE \(which) ORDER BY \(order) LIMIT ?",
            values + [.whole(limit)])
    }

    func item(_ id: String) -> Item? {
        seen(\.seenItems, "SELECT id, json FROM items WHERE id = ? AND deleted = 0", [.text(id)]).first
    }

    /// How many items are on a shelf.
    func count(_ shelf: Shelf) -> Int {
        let found = try? database.rows(
            "SELECT COUNT(*) FROM items WHERE shelf = ? AND deleted = 0", .text(shelf.rawValue)
        ) { $0.whole(0) }
        return found?.first ?? 0
    }

    /// What is in a Collection, what was put in last first.
    func items(in collection: String) -> [Item] {
        seen(
            \.seenItems,
            """
            SELECT items.id, items.json FROM filed CROSS JOIN items ON items.id = filed.item
            WHERE filed.collection = ? AND items.deleted = 0
            ORDER BY filed.created DESC, items.id
            """, [.text(real(collection))])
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

    /// What holds every one of these words, without regard for capitals and accents. The texts are
    /// looked through by `Texts`; `Library.find` asks both.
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
            result(.item, item.id, item.id, "")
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

    func result(_ kind: SearchKind, _ id: String, _ item: String, _ snippet: String)
        -> SearchResult?
    {
        guard let item = self.item(item) else { return nil }
        return SearchResult(
            kind: kind, id: id, itemId: item.id, title: item.name, snippet: snippet, pageKind: nil,
            matchedBy: [], score: 0, withheld: nil)
    }

    // MARK: Reading Feeds

    /// Which entries a list holds.
    nonisolated enum Scope: Hashable, Sendable {
        case all
        case source(String)
        case folder(String)
    }

    /// The subscriptions, by name.
    var sources: [SyncSource] {
        found(SyncSource.self, "SELECT json FROM sources")
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// How many unread entries each source has.
    func unread() -> [String: Int] {
        let rows = try? database.rows(
            "SELECT source, COUNT(*) FROM entries WHERE unread = 1 AND expires > ? GROUP BY source",
            .number(milliseconds())
        ) { ($0.text(0), $0.whole(1)) }
        return Dictionary(uniqueKeysWithValues: rows ?? [])
    }

    /// The newest first. Of the unread ones, `beside` stay in the list once they were read.
    func entries(
        _ scope: Scope, unread: Bool = false, saved: Bool = false, words: String = "",
        beside: [String] = [], limit: Int
    ) -> [Entry] {
        var (which, values) = inside(scope, words)
        if saved { which += " AND saved = 1" }
        if unread {
            // The ids first, as many as the list holds: otherwise every unread entry is read, with
            // all it says, to be put in order.
            which += """
                 AND id IN (
                  SELECT id FROM (
                    SELECT id FROM entries WHERE \(which) AND unread = 1 ORDER BY sort DESC, id LIMIT ?)
                  UNION ALL SELECT value FROM json_each(?))
                """
            let list = (try? Self.json(beside)).map { String(decoding: $0, as: UTF8.self) }
            values += values + [.whole(limit), .text(list ?? "[]")]
        }
        values.append(.whole(limit))
        return seen(
            \.seenEntries, "SELECT id, json FROM entries WHERE \(which) ORDER BY sort DESC, id LIMIT ?",
            values)
    }

    /// The newest unread entries whose feed's text is not here yet.
    func entriesToRead(limit: Int) -> [Entry] {
        seen(
            \.seenEntries,
            """
            SELECT id, json FROM (
              SELECT id, json FROM entries WHERE unread = 1 AND expires > ?
              ORDER BY sort DESC, id LIMIT ?) AS newest
            WHERE NOT EXISTS (
              SELECT 1 FROM entry_texts WHERE entry = newest.id AND origin = 'feed')
            """, [.number(milliseconds()), .whole(limit)])
    }

    /// When the newest unread entry here arrived, by the API's clock: what is marked as read is
    /// what the member could see. Nothing when all of it is read.
    func newestUnread(_ scope: Scope) -> Double? {
        let (which, values) = inside(scope)
        let newest = try? database.ask(
            "SELECT MAX(arrived) FROM entries WHERE \(which) AND unread = 1", values
        ) { $0.isNull(0) ? nil : $0.number(0) }
        return newest?.first ?? nil
    }

    /// The unread entries under one in a list, or those over it, in the order the list has them in:
    /// also those that were not scrolled to yet.
    func unread(
        _ side: Side, _ entry: String, in scope: Scope, saved: Bool = false, words: String = ""
    ) -> [String] {
        var (which, values) = inside(scope, words)
        if saved { which += " AND saved = 1" }
        let (before, after) = side == .older ? ("<", ">") : (">", "<")
        let here = "(SELECT sort FROM entries WHERE id = ?)"
        let found = try? database.ask(
            """
            SELECT id FROM entries WHERE \(which) AND unread = 1
              AND (sort \(before) \(here) OR (sort = \(here) AND id \(after) ?))
            ORDER BY sort DESC, id
            """, values + [.text(entry), .text(entry), .text(entry)]
        ) { $0.text(0) }
        return found ?? []
    }

    /// Of an entry in a list, the newest first.
    nonisolated enum Side: Sendable { case older, newer }

    /// Which entries a list holds: those of a scope, and of them the ones whose title or source has
    /// every word. A source is asked by the name it has here, which the member can change.
    private func inside(_ scope: Scope, _ words: String = "") -> (String, [Database.Value]) {
        var (which, values) = inside(scope)
        let asked = Self.folded([words]).split(whereSeparator: \.isWhitespace).map(String.init)
        guard !asked.isEmpty else { return (which, values) }
        let names = sources.map { (id: $0.id, name: Self.folded([$0.name])) }
        for word in asked {
            let named = names.filter { $0.name.contains(word) }
            let places = named.map { _ in "?" }.joined(separator: ", ")
            which += " AND (instr(words, ?) > 0 OR source IN (\(places)))"
            values += [.text(word)] + named.map { .text($0.id) }
        }
        return (which, values)
    }

    private func inside(_ scope: Scope) -> (String, [Database.Value]) {
        let there = Database.Value.number(milliseconds())
        switch scope {
        case .all: return ("expires > ?", [there])
        case .source(let id): return ("expires > ? AND source = ?", [there, .text(id)])
        case .folder(let folder):
            let members = sources.filter { $0.folder == folder }
            let places = members.map { _ in "?" }.joined(separator: ", ")
            return (
                "expires > ? AND source IN (\(places))",
                [there] + members.map { Database.Value.text($0.id) }
            )
        }
    }

    func entry(_ id: String) -> Entry? {
        seen(
            \.seenEntries, "SELECT id, json FROM entries WHERE id = ? AND expires > ?",
            [.text(id), .number(milliseconds())]
        ).first
    }

    func source(_ id: String) -> SyncSource? {
        found(SyncSource.self, "SELECT json FROM sources WHERE id = ?", .text(id)).first
    }

    /// An entry's text as its feed sent it, or as its page is.
    func text(_ entry: String, _ origin: ContentOrigin) -> Data? {
        let found = try? database.rows(
            "SELECT json FROM entry_texts WHERE entry = ? AND origin = ?", .text(entry),
            .text(origin.rawValue)
        ) { $0.data(0) }
        guard let text = found?.first else { return nil }
        try? database.run(
            "UPDATE entry_texts SET used = ? WHERE entry = ? AND origin = ?",
            .number(milliseconds()), .text(entry), .text(origin.rawValue))
        return text
    }

    func keep(text: Data, ofEntry entry: String, _ origin: ContentOrigin) throws {
        try database.together {
            guard try has(entry) else { return }
            try database.run(
                "INSERT OR REPLACE INTO entry_texts (entry, origin, json, used) VALUES (?, ?, ?, ?)",
                .text(entry), .text(origin.rawValue), .data(text), .number(milliseconds()))
            try database.run(
                """
                DELETE FROM entry_texts WHERE rowid IN (
                  SELECT rowid FROM entry_texts ORDER BY used DESC LIMIT -1 OFFSET ?)
                """, .whole(Self.entryTexts))
        }
    }

    // MARK: Texts

    /// An item whose text, or what a model wrote about it, is not here as the API has it.
    struct Missing {
        var item: Item
        var text: Bool
        var details: Bool
    }

    /// The newest of Reading that cannot be read without a connection yet. Asked each time the app
    /// opens, so it looks at no text itself.
    func itemsToRead(limit: Int) -> [Missing] {
        let found = try? database.rows(
            """
            SELECT items.id, items.json, texts.held IS NULL OR texts.held <> texts.version,
              texts.json IS NULL OR texts.enrichment IS NULL
            FROM items JOIN texts ON texts.item = items.id
            WHERE items.shelf = ? AND items.deleted = 0
            ORDER BY items.created DESC, items.id LIMIT ?
            """, .text(Shelf.reading.rawValue), .whole(limit)
        ) { row -> Missing? in
            let (text, details) = (row.whole(2) == 1, row.whole(3) == 1)
            guard text || details, let item = seenItems.thing(row.text(0), row.data(1)) else {
                return nil
            }
            return Missing(item: item, text: text, details: details && item.enrichment == .done)
        }
        return (found ?? []).compactMap { $0 }.filter { $0.text || $0.details }
    }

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

    /// The version of the text that is kept, which can be older than the API's.
    func heldVersion(_ item: String) -> Double? {
        (try? database.rows(
            "SELECT held FROM texts WHERE item = ? AND json IS NOT NULL AND held IS NOT NULL",
            .text(item)
        ) { $0.number(0) })?.first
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

    /// Every text that is here, each with a mark that changes when it or its details are written.
    func textMarks() -> [String: String] {
        let rows = try? database.rows(
            """
            SELECT item, held || ' ' || COALESCE(length(enrichment), 0) FROM texts
            WHERE json IS NOT NULL
            """
        ) { ($0.text(0), $0.text(1)) }
        return Dictionary(uniqueKeysWithValues: rows ?? [])
    }

    /// A text and its details as they are kept, for `Texts`.
    func textToSearch(_ item: String) -> (json: Data, enrichment: Data)? {
        (try? database.rows(
            "SELECT json, enrichment FROM texts WHERE item = ? AND json IS NOT NULL", .text(item)
        ) { (json: $0.data(0), enrichment: $0.data(1)) })?.first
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

    // MARK: The Librarian

    /// Something of the Librarian's as it was last read, by the name it was kept under (decision
    /// 1110): the board, the conversation, the Encyclopedia's index and the pages that were opened.
    func last<Thing: Decodable>(_ name: String, as type: Thing.Type) -> Thing? {
        found(type, "SELECT json FROM lasts WHERE name = ?", .text(name)).first
    }

    func keep(_ thing: some Encodable, as name: String) throws {
        try database.together {
            try database.run(
                "INSERT OR REPLACE INTO lasts (name, json, used) VALUES (?, ?, ?)",
                .text(name), .data(try Self.json(thing)), .number(milliseconds()))
            // Of the pages and of what items are connected to, those that were opened last stay.
            for kind in ["page:%", "links:%"] where name.hasPrefix(kind.dropLast()) {
                try database.run(
                    """
                    DELETE FROM lasts WHERE name IN (
                      SELECT name FROM lasts WHERE name LIKE ? ORDER BY used DESC LIMIT -1 OFFSET ?)
                    """, .text(kind), .whole(Self.pages))
            }
        }
    }

    /// How long ago it was read, in milliseconds.
    func age(of name: String) -> Double {
        let used = try? database.rows("SELECT used FROM lasts WHERE name = ?", .text(name)) {
            $0.number(0)
        }
        return milliseconds() - (used?.first ?? 0)
    }

    func forget(_ name: String) {
        try? database.run("DELETE FROM lasts WHERE name = ?", .text(name))
    }

    // MARK: Drafts

    /// The member's drafts as they were last read, with what they wrote since. Nil before that.
    var drafts: [Draft]? { last("drafts", as: DraftList.self)?.drafts }

    func draft(_ id: String) -> Draft? { drafts?.first { $0.id == id } }

    /// The words of a draft that wait to be sent, the last ones.
    func waitingDraft(_ id: String) -> Edit? {
        waiting().last { waiting in
            if case .draft(id, _, _, _, _) = waiting.edit { return true }
            return false
        }?.edit
    }

    /// Takes the drafts as the API has them, under the words that wait. A list that was asked for
    /// before a draft was last saved here says less than what is kept.
    func take(_ found: [Draft]) throws {
        try database.together {
            let before = Dictionary((drafts ?? []).map { ($0.id, $0) }) { first, _ in first }
            let newest = found.map { draft in
                before[draft.id].flatMap { $0.updatedAt > draft.updatedAt ? $0 : nil } ?? draft
            }
            try keep(DraftList(drafts: newest), as: "drafts")
            try replay()
        }
    }

    /// Takes one draft as the API has it now.
    func take(_ draft: Draft) throws {
        try database.together {
            try settle(draft, of: draft.id)
            try replay()
        }
    }

    func remove(draft id: String) throws {
        try keep(DraftList(drafts: (drafts ?? []).filter { $0.id != id }), as: "drafts")
    }

    /// This is the draft now, and the words written after it are written on this version.
    private func settle(_ draft: Draft, of before: String) throws {
        let others = (drafts ?? []).filter { $0.id != draft.id }
        try keep(DraftList(drafts: [draft] + others), as: "drafts")
        for later in waiting() {
            guard case .draft(before, let title, let body, let format, _) = later.edit else { continue }
            let edit = Edit.draft(
                id: draft.id, title: title, body: body, format: format, base: draft.updatedAt)
            try database.run(
                "UPDATE queue SET item = ?, json = ? WHERE place = ?",
                .text(draft.id), .data(try Self.json(edit)), .whole(later.place))
        }
    }

    /// The draft is opened by the id it has, whatever became of words once written in it.
    func open(draft id: String) { apart[id] = nil }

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

    private func seen<Thing: Decodable>(
        _ memory: ReferenceWritableKeyPath<Kept, Seen<Thing>>, _ sql: String,
        _ values: [Database.Value]
    ) -> [Thing] {
        let rows = try? database.ask(sql, values) { ($0.text(0), $0.data(1)) }
        return (rows ?? []).compactMap { self[keyPath: memory].thing($0.0, $0.1) }
    }

    func fact<Fact: Decodable>(_ name: String, as type: Fact.Type) -> Fact? {
        found(type, "SELECT value FROM facts WHERE name = ?", .text(name)).first
    }

    func set(_ name: String, to value: (some Encodable)?) throws {
        guard let value else {
            try database.run("DELETE FROM facts WHERE name = ?", .text(name))
            return
        }
        try database.run(
            "INSERT OR REPLACE INTO facts (name, value) VALUES (?, ?)",
            .text(name), .data(try Self.json(value)))
    }

    nonisolated static func json(_ value: some Encodable) throws -> Data {
        try JSONEncoder().encode(value)
    }

    nonisolated static func read<Thing: Decodable>(_ type: Thing.Type, _ data: Data) -> Thing? {
        try? JSONDecoder().decode(type, from: data)
    }

    fileprivate nonisolated static func folded(_ words: [String?]) -> String {
        words.compactMap { $0 }.joined(separator: " ")
            .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }
}

/// Things as they were last read, by their id. What is kept of one says whether it is still so: one
/// that was written since is read again.
private struct Seen<Thing: Decodable> {
    private static var most: Int { 2_000 }
    private var held: [String: (json: Data, thing: Thing)] = [:]

    mutating func thing(_ id: String, _ json: Data) -> Thing? {
        if let found = held[id], found.json == json { return found.thing }
        guard let thing = try? JSONDecoder().decode(Thing.self, from: json) else { return nil }
        if held.count >= Self.most { held = [:] }
        held[id] = (json, thing)
        return thing
    }
}

/// A thing as its row has it, so that writing it is all that is left to do.
nonisolated struct Written<Thing: Encodable & Sendable>: Sendable {
    var thing: Thing
    var json: Data
    var words: String

    fileprivate init(_ thing: Thing, words: [String?]) throws {
        self.thing = thing
        json = try Kept.json(thing)
        self.words = Kept.folded(words)
    }
}

extension Written where Thing == Item {
    nonisolated init(_ item: Item) throws {
        try self.init(item, words: [item.title, item.author, item.site, item.url])
    }
}

extension Written where Thing == Highlight {
    nonisolated init(_ highlight: Highlight) throws {
        try self.init(highlight, words: [highlight.quote, highlight.capture?.description])
    }
}

extension Written where Thing == Note {
    nonisolated init(_ note: Note) throws { try self.init(note, words: [note.body]) }
}

extension Written where Thing == Entry {
    /// What an entry is called in its list.
    nonisolated init(_ entry: Entry) throws {
        try self.init(entry, words: [entry.title ?? entry.summary])
    }
}

/// A page of changes, ready for the tables.
nonisolated struct WrittenPage: Sendable {
    let page: SyncPage
    let items: [Written<Item>]
    let highlights: [Written<Highlight>]
    let notes: [Written<Note>]
    let entries: [Written<Entry>]

    init(_ page: SyncPage) throws {
        self.page = page
        items = try page.items.map { try Written($0) }
        highlights = try page.highlights.map { try Written($0) }
        notes = try page.notes.map { try Written($0) }
        entries = try page.entries.map { try Written($0) }
    }

    /// Away from the screen's own work: a page is two hundred things, and more.
    @concurrent static func of(_ page: SyncPage) async throws -> WrittenPage {
        try WrittenPage(page)
    }
}

extension Item {
    /// Reading on moves its progress, and never back, as the API has it.
    fileprivate mutating func came(to fraction: Double, isStarted: Bool) {
        readingFraction = fraction
        if fraction >= 0.97 {
            progress = .finished
        } else if fraction > 0 || isStarted, progress == .unread {
            progress = .inProgress
        }
    }
}
