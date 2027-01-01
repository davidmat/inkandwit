import Foundation

/// What went wrong with the library's file (decision 1410). Nothing of the library is in it.
nonisolated enum KeptFault: Equatable, Sendable {
    /// It was damaged and is made anew. `saved` is how many changes that waited were taken out of
    /// it, and `isAll` says that none was lost.
    case damaged(saved: Int, isAll: Bool)
    /// The phone did not let it be opened, and the library is in memory. The code is SQLite's.
    case notOpened(code: Int32)
}

/// What is nowhere but in a library's file: the changes that were not sent yet, and what was typed.
/// The rest is the API's to give again.
struct Left {
    struct Waiting {
        var place: Int
        var key: String
        var kind: String?
        var item: String
        var json: Data
        var made: Double
    }

    private(set) var me: Me?
    /// The words of a draft that were sent and not answered (`Kept.isTried`).
    private(set) var tried: Int?
    private(set) var edits: [Waiting] = []
    private(set) var ids: [(phone: String, api: String)] = []
    private(set) var lasts: [(name: String, json: Data, used: Double)] = []
    /// Every row was there to be read.
    private(set) var isAll = true

    init(_ database: Database) { read(database) }

    /// Reads what a damaged file still says. Of one that says nothing any more, nothing is left.
    init(damaged file: URL) {
        guard let database = try? Database(path: file.path(percentEncoded: false), damaged: true)
        else {
            isAll = false
            return
        }
        read(database)
    }

    private mutating func read(_ database: Database) {
        func fact<Fact: Decodable>(_ name: String, _ type: Fact.Type) -> Fact? {
            let found = try? database.rows(
                "SELECT value FROM facts WHERE +name = ?", .text(name), read: { $0.data(0) })
            return found?.first.flatMap { Kept.read(type, $0) }
        }
        me = fact("me", Me.self)
        tried = fact("tried", Int.self)
        // From both ends, so a part that cannot be read costs only what is in it.
        var found: [Int: Waiting] = [:]
        for order in ["ASC", "DESC"] {
            do {
                _ = try database.rows(
                    "SELECT place, key, kind, item, json, made FROM queue ORDER BY place \(order)"
                ) { row in
                    let waiting = Waiting(
                        place: row.whole(0), key: row.text(1),
                        kind: row.isNull(2) ? nil : row.text(2), item: row.text(3),
                        json: row.data(4), made: row.number(5))
                    guard Kept.read(Edit.self, waiting.json) != nil else {
                        isAll = false
                        return
                    }
                    found[waiting.place] = waiting
                }
                break
            } catch {
                isAll = false
            }
        }
        edits = found.values.sorted { $0.place < $1.place }
        _ = try? database.rows("SELECT phone, api FROM ids") { ids.append(($0.text(0), $0.text(1))) }
        for name in ["drafts", "draft", "searches"] {
            _ = try? database.rows(
                "SELECT json, used FROM lasts WHERE +name = ?", .text(name)
            ) { lasts.append((name, $0.data(0), $0.number(1))) }
        }
    }

    // MARK: Its files

    private static let ends = ["", "-wal", "-shm"]
    private static let mark = "damaged-"

    /// Puts a damaged file under another name, so that a new one can take its place.
    static func setAside(_ file: URL) throws {
        let files = FileManager.default
        let name = "\(mark)\(UUID().uuidString).sqlite"
        let aside = file.deletingLastPathComponent().appending(path: name)
        let (from, to) = (path(file), path(aside))
        // What was written last is in the second one: without the first it would be lost.
        let all = ends.reversed().filter { files.fileExists(atPath: from + $0) }
        do {
            // Copied and not moved: the system's SQLite reads nothing more of a file that was moved
            // while a connection to it was open, also through another one (SQLITE_IOERR_VNODE).
            for end in all { try files.copyItem(atPath: from + end, toPath: to + end) }
        } catch {
            // No room for a copy, perhaps.
            delete(aside)
            for end in all { try files.moveItem(atPath: from + end, toPath: to + end) }
            return
        }
        for end in all { try files.removeItem(atPath: from + end) }
    }

    static func setAside(beside file: URL) -> [URL] {
        let folder = file.deletingLastPathComponent()
        let names = (try? FileManager.default.contentsOfDirectory(atPath: path(folder))) ?? []
        return names.filter { $0.hasPrefix(mark) && $0.hasSuffix(".sqlite") }
            .map { folder.appending(path: $0) }
    }

    static func delete(_ file: URL) {
        for end in ends { try? FileManager.default.removeItem(atPath: path(file) + end) }
    }

    private static func path(_ file: URL) -> String { file.path(percentEncoded: false) }
}

extension Kept {
    /// Puts what was left in another file, or in memory, into this one, and says how many changes
    /// that were. What another member left is theirs, and is left out.
    @discardableResult
    func take(_ left: Left) throws -> Int {
        try database.together {
            guard let owner = left.me, me == nil || me?.id == owner.id else { return 0 }
            if me == nil { try set("me", to: owner) }
            let isEmpty = waiting().isEmpty
            var saved = 0
            for edit in left.edits {
                // One that was taken before and could not be deleted there.
                let isHere = try !database.rows(
                    "SELECT 1 FROM queue WHERE key = ?", .text(edit.key), read: { _ in true }
                ).isEmpty
                saved += 1
                guard !isHere else { continue }
                // In an empty queue each keeps its place: one of them may be on its way.
                try database.run(
                    "INSERT INTO queue (place, key, kind, item, json, made) VALUES (?, ?, ?, ?, ?, ?)",
                    isEmpty ? .whole(edit.place) : .null, .text(edit.key), .text(edit.kind),
                    .text(edit.item), .data(edit.json), .number(edit.made))
            }
            if isEmpty, let tried = left.tried { try set("tried", to: tried) }
            for id in left.ids {
                try database.run(
                    "INSERT OR IGNORE INTO ids (phone, api) VALUES (?, ?)", .text(id.phone),
                    .text(id.api))
            }
            for last in left.lasts {
                try database.run(
                    """
                    INSERT INTO lasts (name, json, used) VALUES (?, ?, ?)
                    ON CONFLICT (name) DO UPDATE SET json = excluded.json, used = excluded.used
                    WHERE excluded.used > used
                    """, .text(last.name), .data(last.json), .number(last.used))
            }
            try replay()
            return saved
        }
    }
}
