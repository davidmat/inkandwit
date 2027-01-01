import Foundation

/// The PDFs kept on this phone (decision 1113): those that were opened, up to a limit, each with
/// where its text is on its pages. They are the API's to give again, so they are in no backup.
final class Files {
    static let room = 500 * 1024 * 1024
    /// The pictures of texts, which have a room of their own.
    let pictures: Pictures
    private let folder: URL
    private let room: Int
    /// The recordings the member asked to keep, which have a room of their own.
    let recordings: Recordings

    init(folder: URL, room: Int = Files.room, recordings: Recordings, pictures: Pictures? = nil) {
        self.folder = folder
        self.room = room
        self.recordings = recordings
        self.pictures =
            pictures
            ?? Pictures(folder: folder.deletingLastPathComponent().appending(path: "\(folder.lastPathComponent)-pictures"))
    }

    static func open() -> Files {
        let library = URL.applicationSupportDirectory.appending(path: "Library")
        return Files(
            folder: library.appending(path: "files"),
            recordings: Recordings(
                folder: library.appending(path: "recordings"), downloads: SystemDownloads()))
    }

    /// For the tests and the demo library.
    static func temporary(room: Int = Files.room, pictures: Pictures? = nil) -> Files {
        Files(
            folder: URL.temporaryDirectory.appending(path: "files-\(UUID().uuidString)"), room: room,
            recordings: Recordings(
                folder: URL.temporaryDirectory.appending(path: "recordings-\(UUID().uuidString)"),
                downloads: StillDownloads()),
            pictures: pictures)
    }

    /// The PDF of an item, kept with the text of this version: the places on its pages count in it.
    func pdf(_ item: String, version: Double) -> (file: URL, layout: Data)? {
        let home = home(item)
        let file = home.appending(path: Self.name(version, "pdf"))
        guard FileManager.default.fileExists(atPath: file.path(percentEncoded: false)),
            let layout = try? Data(contentsOf: home.appending(path: Self.name(version, "json")))
        else { return nil }
        // The ones opened longest ago go first.
        try? FileManager.default.setAttributes(
            [.modificationDate: Date.now], ofItemAtPath: home.path(percentEncoded: false))
        return (file, layout)
    }

    /// Takes a file that was just read, in place of what was kept of the item.
    func keep(_ file: URL, layout: Data, of item: String, version: Double) throws -> URL {
        let home = home(item)
        try? FileManager.default.removeItem(at: home)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        // Signing out takes the folder away as well, so it is said each time.
        var folder = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        let place = home.appending(path: Self.name(version, "pdf"))
        try layout.write(to: home.appending(path: Self.name(version, "json")))
        try FileManager.default.moveItem(at: file, to: place)
        makeRoom(for: home)
        return place
    }

    func clear() {
        try? FileManager.default.removeItem(at: folder)
        recordings.clear()
        pictures.clear()
    }

    /// Deletes the files of what is in the library no more.
    func only(_ isThere: (String) -> Bool) {
        for home in homes() where !isThere(home.lastPathComponent) {
            try? FileManager.default.removeItem(at: home)
        }
        recordings.only(isThere)
    }

    private func makeRoom(for newest: URL) {
        let kept = homes().filter { $0.lastPathComponent != newest.lastPathComponent }
            .map { (home: $0, size: size(of: $0), used: used($0)) }
            .sorted { $0.used > $1.used }
        var total = size(of: newest)
        for one in kept {
            total += one.size
            if total > room { try? FileManager.default.removeItem(at: one.home) }
        }
    }

    /// An id is letters, digits and dashes; anything else in it is no path.
    private func home(_ item: String) -> URL {
        folder.appending(
            path: item.addingPercentEncoding(withAllowedCharacters: Self.plain) ?? "item",
            directoryHint: .isDirectory)
    }

    private static let plain = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))

    private static func name(_ version: Double, _ kind: String) -> String {
        "\(Int(version)).\(kind)"
    }

    func homes() -> [URL] {
        (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil))
            ?? []
    }

    func size(of home: URL) -> Int {
        let files = try? FileManager.default.contentsOfDirectory(
            at: home, includingPropertiesForKeys: [.fileSizeKey])
        return (files ?? []).reduce(0) { total, file in
            total + ((try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        }
    }

    private func used(_ home: URL) -> Date {
        let found = try? FileManager.default.attributesOfItem(
            atPath: home.path(percentEncoded: false))
        return found?[.modificationDate] as? Date ?? .distantPast
    }
}
