import Foundation

/// What is kept on this phone to read without a connection, and the room it takes. All of it is the
/// API's to give again; the library itself and the changes that wait are not counted (decision 1453).
nonisolated struct KeptRoom: Equatable, Sendable {
    nonisolated struct Part: Equatable, Sendable {
        var count = 0
        var bytes = 0
    }

    var texts = Part()
    var entries = Part()
    var pages = Part()
    var files = Part()
    var pictures = Part()

    var bytes: Int { [texts, entries, pages, files, pictures].reduce(0) { $0 + $1.bytes } }
    var isEmpty: Bool { bytes == 0 }
}

extension Kept {
    /// The length of a text is known without reading it.
    fileprivate func room(_ sql: String) -> KeptRoom.Part {
        let found = try? database.rows(sql) { KeptRoom.Part(count: $0.whole(0), bytes: $0.whole(1)) }
        return found?.first ?? KeptRoom.Part()
    }

    fileprivate func letGoOfTexts() throws {
        try database.together {
            try database.script(
                """
                UPDATE texts SET json = NULL, held = NULL, enrichment = NULL;
                DELETE FROM entry_texts;
                DELETE FROM lasts WHERE name LIKE 'page:%';
                """)
        }
        // The file gets smaller only when it is written anew.
        try? database.script("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);")
    }
}

extension Files {
    fileprivate var measured: KeptRoom.Part {
        let homes = homes()
        return KeptRoom.Part(count: homes.count, bytes: homes.reduce(0) { $0 + size(of: $1) })
    }

    /// The PDFs alone. `clear` is for signing out, and takes what the member asked to keep as well.
    fileprivate func letGoOfPDFs() {
        for home in homes() { try? FileManager.default.removeItem(at: home) }
    }
}

extension Library {
    func room() -> KeptRoom {
        let pictures = files.pictures.kept
        var texts = kept.room(
            """
            SELECT COUNT(*), COALESCE(SUM(LENGTH(json) + COALESCE(LENGTH(enrichment), 0)), 0)
            FROM texts WHERE json IS NOT NULL
            """)
        if texts.count > 0 { texts.bytes += indexSize }
        return KeptRoom(
            texts: texts,
            entries: kept.room(
                "SELECT COUNT(DISTINCT entry), COALESCE(SUM(LENGTH(json)), 0) FROM entry_texts"),
            pages: kept.room(
                "SELECT COUNT(*), COALESCE(SUM(LENGTH(json)), 0) FROM lasts WHERE name LIKE 'page:%'"),
            files: files.measured,
            pictures: KeptRoom.Part(count: pictures.count, bytes: pictures.bytes))
    }

    /// The index the texts are searched by (`Texts.swift`), which goes with them.
    private var indexSize: Int {
        guard let folder = kept.file?.deletingLastPathComponent() else { return 0 }
        return ["", "-wal", "-shm"].reduce(0) { total, end in
            let file = folder.appending(path: "texts.sqlite\(end)")
            return total + ((try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        }
    }

    /// Lets go of what the API can give again. The library, what was read of the Librarian and the
    /// changes that wait stay.
    func letGoOfWhatIsKept() async throws {
        files.letGoOfPDFs()
        files.pictures.clear()
        do { try kept.letGoOfTexts() } catch { throw Failure.phoneFull }
        await texts.clear(turn: turn)
        await followTexts()
    }
}
