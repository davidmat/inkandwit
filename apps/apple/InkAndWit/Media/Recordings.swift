import Foundation

/// The recordings the member keeps on this phone, to hear them without a connection (decision 1435).
/// Nothing is kept by itself, and nothing leaves by itself to make room: each was asked for. They are
/// in no backup, and signing out deletes them.
@Observable
final class Recordings {
    enum State: Equatable {
        /// On its way: how much of it is here, once that is known.
        case coming(Double?)
        /// Here, with its size in bytes.
        case kept(Int)
    }

    static let room = 2 * 1000 * 1000 * 1000

    private(set) var states: [String: State] = [:]
    /// Says why one was not kept.
    @ObservationIgnored var say: (String) -> Void = { _ in }
    @ObservationIgnored private let folder: URL
    @ObservationIgnored private let room: Int
    @ObservationIgnored private let downloads: any Downloads
    /// Whose downloads these are: one that was begun before the member signed out is let go of when
    /// it arrives. It is in the folder, which goes then.
    @ObservationIgnored private var owner: String
    /// The download each item waits for. One asked for again is another, which stopping the first
    /// leaves alone.
    @ObservationIgnored private var tags: [String: String] = [:]
    /// What the member stopped can still arrive, in the moment before the system hears of it.
    @ObservationIgnored private var stopped: Set<String> = []

    init(folder: URL, room: Int = Recordings.room, downloads: any Downloads) {
        self.folder = folder
        self.room = room
        self.downloads = downloads
        owner = (try? String(contentsOf: folder.appending(path: "owner"), encoding: .utf8)) ?? ""
        for home in homes() {
            guard let file = Self.recording(in: home) else {
                try? FileManager.default.removeItem(at: home)
                continue
            }
            states[home.lastPathComponent] = .kept(Self.size(of: file))
        }
        downloads.onEvent = { [weak self] in self?.heard($0) }
        // What went on while the app was away is shown again.
        Task { [weak self] in
            let running = await downloads.running()
            guard let self else { return }
            for tag in running {
                if let item = own(tag) {
                    if states[item] == nil { states[item] = .coming(nil) }
                    if !isKept(item), tags[item] == nil { tags[item] = tag }
                } else {
                    downloads.cancel(tag)
                }
            }
        }
    }

    /// What all of it takes, for the page that says what the phone keeps.
    var size: Int {
        states.values.reduce(0) { total, state in
            if case .kept(let size) = state { total + size } else { total }
        }
    }

    /// The recording of an item, to be played from this phone.
    func file(_ item: String) -> URL? {
        guard case .kept = states[item] else { return nil }
        return Self.recording(in: home(item))
    }

    // MARK: Keeping and letting go

    func keep(_ item: String, from request: URLRequest) throws {
        guard states[item] == nil else { return }
        guard size < room else { throw Self.full }
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            if owner.isEmpty {
                let made = UUID().uuidString
                try made.write(to: folder.appending(path: "owner"), atomically: true, encoding: .utf8)
                owner = made
            }
        } catch {
            throw Failure(words: String(localized: "This \(ThisDevice.name) has no room for it."), status: 0)
        }
        var folder = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        states[item] = .coming(nil)
        let tag = "\(owner)/\(item)/\(UUID().uuidString)"
        tags[item] = tag
        downloads.begin(request, tag: tag)
    }

    /// Stops its download, or deletes it.
    func remove(_ item: String) {
        if let tag = tags.removeValue(forKey: item) {
            downloads.cancel(tag)
            stopped.insert(tag)
        }
        states[item] = nil
        try? FileManager.default.removeItem(at: home(item))
    }

    func clear() {
        for tag in tags.values { downloads.cancel(tag) }
        tags = [:]
        states = [:]
        stopped = []
        owner = ""
        try? FileManager.default.removeItem(at: folder)
    }

    /// Lets go of what is in the library no more.
    func only(_ isThere: (String) -> Bool) {
        for item in states.keys where !isThere(item) { remove(item) }
    }

    // MARK: What the downloads tell

    private func heard(_ event: DownloadEvent) {
        switch event {
        case .came(let tag, let bytes, let all):
            guard let item = own(tag), case .coming(let before) = states[item] ?? .coming(nil)
            else { return }
            if let all, size + all > room {
                remove(item)
                return say(Self.full.words)
            }
            guard let all, all > 0 else { return }
            let now = Double(bytes) / Double(all)
            // A row is drawn again for each, so not for every piece.
            if now - (before ?? -1) >= 0.01 { states[item] = .coming(now) }
        case .arrived(let tag, let file, let status, let type):
            defer { try? FileManager.default.removeItem(at: file) }
            guard let item = own(tag), !isKept(item) else { return }
            guard (200..<300).contains(status), Self.isSound(type) else {
                return fail(item)
            }
            let size = Self.size(of: file)
            guard self.size + size <= room else {
                remove(item)
                return say(Self.full.words)
            }
            let home = home(item)
            do {
                try? FileManager.default.removeItem(at: home)
                try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
                // The player tells what it is by its name.
                try FileManager.default.moveItem(
                    at: file, to: home.appending(path: "recording.\(Self.ending(type, file))"))
                states[item] = .kept(size)
                tags[item] = nil
            } catch { fail(item) }
        case .failed(let tag):
            if let item = own(tag), !isKept(item) { fail(item) }
        }
    }

    private func fail(_ item: String) {
        remove(item)
        say(String(localized: "A recording could not be kept on this \(ThisDevice.name). Try again."))
    }

    private func isKept(_ item: String) -> Bool {
        if case .kept = states[item] { true } else { false }
    }

    private static let full = Failure(
        words: String(
            localized: "Recordings take 2 GB of this \(ThisDevice.name) at most. Remove one to keep another."),
        status: 0)

    // MARK: Names

    /// The item of a download of this member's; nil for one begun for another.
    private func own(_ tag: String) -> String? {
        let parts = tag.split(separator: "/").map(String.init)
        guard parts.count == 3, parts[0] == owner, !stopped.contains(tag) else { return nil }
        return parts[1]
    }

    /// An id is letters, digits and dashes; anything else in it is no path.
    private func home(_ item: String) -> URL {
        folder.appending(
            path: item.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") },
            directoryHint: .isDirectory)
    }

    private func homes() -> [URL] {
        let found = try? FileManager.default.contentsOfDirectory(
            at: folder, includingPropertiesForKeys: nil)
        return (found ?? []).filter { $0.lastPathComponent != "owner" }
    }

    private static func recording(in home: URL) -> URL? {
        (try? FileManager.default.contentsOfDirectory(at: home, includingPropertiesForKeys: nil))?
            .first { $0.lastPathComponent.hasPrefix("recording.") }
    }

    private static func size(of file: URL) -> Int {
        (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
    }

    /// A page that says the recording is gone comes as an answer too.
    private static func isSound(_ type: String?) -> Bool {
        guard let type = type?.lowercased() else { return true }
        return !(type.hasPrefix("text/") || type.contains("json") || type.contains("xml"))
    }

    private static func ending(_ type: String?, _ file: URL) -> String {
        switch type?.lowercased() {
        case "audio/mpeg", "audio/mp3": "mp3"
        case "audio/mp4", "audio/x-m4a", "audio/m4a", "video/mp4": "m4a"
        case "audio/aac", "audio/aacp": "aac"
        case "audio/wav", "audio/x-wav", "audio/wave": "wav"
        case "audio/flac", "audio/x-flac": "flac"
        default: file.pathExtension.isEmpty ? "mp3" : file.pathExtension
        }
    }
}

/// What a download says, each with the tag it was begun with.
nonisolated enum DownloadEvent: Sendable {
    /// `all` is nil while nobody said how large it is.
    case came(tag: String, bytes: Int, all: Int?)
    /// The file is the receiver's to move or delete.
    case arrived(tag: String, file: URL, status: Int, type: String?)
    case failed(tag: String)
}

/// Downloads that go on when the app is left: the system's, and ones that stand still in the tests and
/// the demo library.
protocol Downloads: AnyObject {
    var onEvent: (DownloadEvent) -> Void { get set }
    func begin(_ request: URLRequest, tag: String)
    func cancel(_ tag: String)
    /// The tags of what is under way.
    func running() async -> [String]
}

final class StillDownloads: Downloads {
    var onEvent: (DownloadEvent) -> Void = { _ in }
    private(set) var tags: [String] = []

    func begin(_ request: URLRequest, tag: String) {
        tags.append(tag)
        onEvent(.came(tag: tag, bytes: 40, all: 100))
    }
    func cancel(_ tag: String) { tags.removeAll { $0 == tag } }
    func running() async -> [String] { tags }
}

extension Library {
    var recordings: Recordings { files.recordings }

    /// Keeps the recording an item is, with its text. The system goes on with it when the app is left.
    func keepRecording(_ item: Item) async throws {
        let player = try await api.media(item.id).player
        guard player?.kind == "audio", let address = player?.src.flatMap({ URL(string: $0) }) else {
            throw Failure(
                words: String(localized: "This recording plays only where it came from."), status: 0)
        }
        // It may have left the library meanwhile, or the member.
        guard kept.item(item.id) != nil else { return }
        try recordings.keep(item.id, from: api.ownFile(address, of: item.id) ?? URLRequest(url: address))
        _ = try? await text(item.id)
    }
}
