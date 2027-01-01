import Foundation

/// Finds the kept texts by what they say (decision 1411): an index of SQLite's own full text search
/// in a file beside the library. It is made from the library and can be made again at any time, and
/// it works on a thread of its own, so a long text costs the screen nothing.
actor Texts {
    struct Found: Sendable, Equatable {
        var item: String
        /// The words around what was found.
        var passage: String
    }

    private let file: URL?
    private var open: Database?
    /// Goes up when the library leaves the phone: what was on its way here is then not taken.
    private var turn = 0

    /// Without a file it is in memory, for the tests and the demo library.
    init(file: URL?) { self.file = file }

    /// Lets go of every text the library holds no more, and says which ones it has to be given.
    func missing(_ marks: [String: String], turn: Int) -> [String] {
        guard turn == self.turn else { return [] }
        return using { database in
            let here = try database.rows("SELECT item, mark FROM marks") { ($0.text(0), $0.text(1)) }
            var known: Set<String> = []
            for (item, mark) in here {
                if marks[item] == mark {
                    known.insert(item)
                } else if marks[item] == nil {
                    // One that only changed is found by what it said until it is given again.
                    try Self.remove(item, from: database)
                }
            }
            return marks.keys.filter { !known.contains($0) }.sorted()
        } ?? []
    }

    func keep(_ item: String, mark: String, json: Data, enrichment: Data, turn: Int) {
        guard turn == self.turn else { return }
        let details = try? JSONDecoder().decode(ItemEnrichment.self, from: enrichment)
        let about = [details?.summary, details?.whyItMatters].compactMap { $0 }
            + (details?.keyPoints ?? [])
        let text = Self.words(of: json)
        _ = using { database in
            try database.together {
                try Self.remove(item, from: database)
                try database.run("INSERT INTO marks (item, mark) VALUES (?, ?)", .text(item), .text(mark))
                try database.run(
                    """
                    INSERT INTO words (rowid, text, about)
                    VALUES ((SELECT rowid FROM marks WHERE item = ?), ?, ?)
                    """, .text(item), .text(text), .text(about.joined(separator: "\n")))
            }
        }
    }

    /// The texts that hold every one of these words, or words that begin so, the best first.
    func search(_ words: String, limit: Int) -> [Found] {
        // In quotes, so nothing that was typed is read as one of the search's own signs.
        let asked = words.split(whereSeparator: \.isWhitespace)
            .filter { $0.contains { $0.isLetter || $0.isNumber } }
            .map { "\"\($0.replacingOccurrences(of: "\"", with: "\"\""))\"*" }
        guard !asked.isEmpty else { return [] }
        return using { database in
            try database.rows(
                """
                SELECT marks.item, snippet(words, -1, '', '', '…', 30)
                FROM words JOIN marks ON marks.rowid = words.rowid
                WHERE words MATCH ? ORDER BY rank LIMIT ?
                """, .text(asked.joined(separator: " AND ")), .whole(limit)
            ) { Found(item: $0.text(0), passage: Self.line($0.text(1))) }
        } ?? []
    }

    /// Everything goes, with the file.
    func clear(turn: Int) {
        self.turn = max(turn, self.turn)
        open = nil
        deleteFile()
    }

    // MARK: Its file

    /// Asks the index. One that fails is made anew: nothing in it is nowhere else.
    private func using<Answer>(_ work: (Database) throws -> Answer) -> Answer? {
        do {
            return try work(try database())
        } catch {
            open = nil
            deleteFile()
            return nil
        }
    }

    private func database() throws -> Database {
        if let open { return open }
        let made: Database
        do { made = try Self.make(file?.path(percentEncoded: false)) } catch {
            deleteFile()
            // When the phone lets none be kept, one in memory serves until the app ends.
            made = try (try? Self.make(file?.path(percentEncoded: false))) ?? Self.make(nil)
        }
        open = made
        return made
    }

    private static let schema = 1

    private static func make(_ path: String?) throws -> Database {
        let database = try Database(path: path ?? ":memory:")
        guard try database.rows("PRAGMA user_version", read: { $0.whole(0) }) != [schema] else {
            return database
        }
        try database.script(
            """
            BEGIN;
            DROP TABLE IF EXISTS marks;
            DROP TABLE IF EXISTS words;
            CREATE TABLE marks (rowid INTEGER PRIMARY KEY, item TEXT NOT NULL UNIQUE, mark TEXT NOT NULL);
            CREATE VIRTUAL TABLE words USING fts5(
              text, about, tokenize = 'unicode61 remove_diacritics 2');
            -- A text that leaves takes its words out of the index too, and not only its row.
            INSERT INTO words (words, rank) VALUES ('secure-delete', 1);
            PRAGMA user_version = \(schema);
            COMMIT;
            """)
        return database
    }

    private static func remove(_ item: String, from database: Database) throws {
        try database.run(
            "DELETE FROM words WHERE rowid = (SELECT rowid FROM marks WHERE item = ?)", .text(item))
        try database.run("DELETE FROM marks WHERE item = ?", .text(item))
    }

    private func deleteFile() {
        guard let path = file?.path(percentEncoded: false) else { return }
        for end in ["", "-wal", "-shm"] { try? FileManager.default.removeItem(atPath: path + end) }
    }

    // MARK: The words of a text

    /// What a text says, as `describedText` of `packages/reader` has it: the words of each block,
    /// with what a described picture shows.
    static func words(of json: Data) -> String {
        let content = try? JSONSerialization.jsonObject(with: json) as? [String: Any]
        return words(of: content?["blocks"])
    }

    private static func words(of blocks: Any?) -> String {
        (blocks as? [[String: Any]] ?? []).map { block in
            let parts: [String] =
                switch block["type"] as? String {
                case "list": (block["items"] as? [Any] ?? []).map(words)
                case "table":
                    (block["rows"] as? [[String: Any]] ?? []).flatMap { row in
                        (row["cells"] as? [[String: Any]] ?? []).map { inlines($0["content"]) }
                    }
                default:
                    [
                        inlines(block["content"]), block["text"] as? String ?? "",
                        block["latex"] as? String ?? "", inlines(block["caption"]),
                        block["description"] as? String ?? "", words(of: block["blocks"]),
                        words(of: block["transcript"]),
                    ]
                }
            return parts.filter { !$0.isEmpty }.joined(separator: "\n")
        }.filter { !$0.isEmpty }.joined(separator: "\n")
    }

    private static func inlines(_ content: Any?) -> String {
        (content as? [[String: Any]] ?? []).map {
            $0["math"] as? String ?? $0["text"] as? String ?? ""
        }.joined()
    }

    private static func line(_ passage: String) -> String {
        passage.split(whereSeparator: \.isNewline).joined(separator: " ")
    }
}

extension Library {
    /// Looks through what is on the phone: titles, highlights and notes, and then the texts
    /// themselves, with the passage each was found by.
    func find(_ words: String, limit: Int = 50) async -> [SearchResult] {
        let named = kept.search(words, limit: limit)
        let found = await texts.search(words, limit: limit)
        let known = Set(named.filter { $0.kind == .item }.map(\.id))
        // One that was deleted since is not in the library any more.
        let said = found.filter { !known.contains($0.item) }.compactMap {
            kept.result(.item, $0.item, $0.item, $0.passage)
        }
        let items = named.prefix { $0.kind == .item }
        return items + said + named.dropFirst(items.count)
    }

    /// Brings the index of the texts in step with the texts that are kept: what was read, read anew
    /// or left the phone since.
    func followTexts() async {
        isTextAdded = true
        guard !isFollowing else { return }
        isFollowing = true
        defer { isFollowing = false }
        while isTextAdded {
            isTextAdded = false
            let mine = turn
            let marks = kept.textMarks()
            for item in await texts.missing(marks, turn: mine) {
                guard mine == turn else { break }
                guard let mark = marks[item], let text = kept.textToSearch(item) else { continue }
                await texts.keep(
                    item, mark: mark, json: text.json, enrichment: text.enrichment, turn: mine)
            }
        }
    }
}
