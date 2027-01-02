import Foundation

/// What was shared or added without a connection, kept in the App Group until the app next opens.
/// Each is a file of its own, so the share sheet and the app never write the same one.
struct Waiting {
    struct Link: Codable, Equatable {
        /// Empty for a file.
        var url: String
        var html: String?
        /// Whose library it is for: another member who signs in on this phone gets none of it.
        var member: String
        /// The shelf the member picked for it.
        var shelf: String?
        /// A PDF, an EPUB or a text, by its name in the folder that stands beside this.
        var file: String?
    }

    /// What was saved, and what the API will never take.
    struct Sent {
        var links = 0
        var files = 0
        var refused: [String] = []

        var saved: Int { links + files }

        /// What the member is told, or nil when nothing happened.
        var words: String? {
            var words: [String] = []
            if saved > 0 {
                // Each a sentence of its own: another language joins and counts in its own way.
                let said =
                    switch (links, files) {
                    case (1, 0): String(localized: "Saved a link you shared offline.")
                    case (_, 0): String(localized: "Saved \(links) links you shared offline.")
                    case (0, 1): String(localized: "Saved a file you shared offline.")
                    case (0, _): String(localized: "Saved \(files) files you shared offline.")
                    case (1, 1): String(localized: "Saved a link and a file you shared offline.")
                    case (1, _): String(localized: "Saved a link and \(files) files you shared offline.")
                    case (_, 1): String(localized: "Saved \(links) links and a file you shared offline.")
                    default: String(localized: "Saved \(links) links and \(files) files you shared offline.")
                    }
                words.append(said)
            }
            // By its address, so the member can still find it.
            if let first = refused.first {
                let name = String(first.prefix(80))
                words.append(
                    refused.count == 1
                        ? String(localized: "Could not save \(name).")
                        : String(localized: "Could not save \(name) and \(refused.count - 1) more."))
            }
            return words.isEmpty ? nil : words.joined(separator: " ")
        }
    }

    static let shared = Waiting(group: AppEnvironment.group)

    /// Above this many bytes in all, a page waits by its address alone.
    static let roomForPages = 100 * 1024 * 1024
    /// As much as this waits in files, at most.
    static let roomForFiles = 400 * 1024 * 1024

    private let folder: URL
    private let settings: UserDefaults

    init?(group: String) {
        let files = FileManager.default
        guard let shared = files.containerURL(forSecurityApplicationGroupIdentifier: group),
            let settings = UserDefaults(suiteName: group)
        else { return nil }
        self.init(folder: shared.appending(path: "Waiting"), settings: settings)
    }

    init(folder: URL, settings: UserDefaults) {
        self.folder = folder
        self.settings = settings
    }

    /// Who is signed in, which the app says and the share sheet asks.
    var member: String? {
        get { settings.string(forKey: "member") }
        nonmutating set { settings.set(newValue, forKey: "member") }
    }

    /// False when it was not kept: nobody is known to be signed in, or the phone is full.
    func keep(_ url: String, html: String?, shelf: Shelf? = nil) -> Bool {
        guard let member else { return false }
        let held = files.reduce(0) { $0 + Self.size(of: $1) }
        let page = held + (html?.utf8.count ?? 0) > Self.roomForPages ? nil : html
        return write(
            Link(url: url, html: page, member: member, shelf: shelf?.rawValue), as: Self.newName())
    }

    /// Keeps a copy of a file, which the other app takes back. False also when it is one the API
    /// does not take, or when too much waits already.
    func keep(file: URL) -> Bool {
        let size = Self.size(of: file)
        let held = files.compactMap(document(of:)).reduce(0) { $0 + Self.size(of: $1) }
        guard let member, size > 0, size <= API.maxUpload, held + size <= Self.roomForFiles
        else { return false }
        let name = Self.newName()
        let place = folder.appending(path: name)
        do {
            try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
            try FileManager.default.copyItem(at: file, to: place.appending(path: file.lastPathComponent))
        } catch {
            try? FileManager.default.removeItem(at: place)
            return false
        }
        // Said last: what is copied in part is never sent.
        let isKept = write(
            Link(url: "", html: nil, member: member, file: file.lastPathComponent), as: name)
        if !isKept { try? FileManager.default.removeItem(at: place) }
        return isKept
    }

    /// The time first, so they are saved in the order they were shared.
    private static func newName() -> String {
        "\(Int(Date.now.timeIntervalSince1970 * 1_000_000))-\(UUID().uuidString)"
    }

    /// Asked of the disk each time: a URL remembers the size it was first asked for.
    private static func size(of file: URL) -> Int {
        let facts = try? FileManager.default.attributesOfItem(atPath: file.path(percentEncoded: false))
        return facts?[.size] as? Int ?? 0
    }

    private func write(_ link: Link, as name: String) -> Bool {
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try JSONEncoder().encode(link).write(
                to: folder.appending(path: "\(name).json"),
                options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            return true
        } catch {
            return false
        }
    }

    /// The copy that waits with one of `files`.
    private func document(of file: URL) -> URL? {
        link(in: file)?.file.map { file.deletingPathExtension().appending(path: $0) }
    }

    private func remove(_ file: URL) {
        try? FileManager.default.removeItem(at: file)
        try? FileManager.default.removeItem(at: file.deletingPathExtension())
    }

    private var files: [URL] {
        let found = try? FileManager.default.contentsOfDirectory(
            at: folder, includingPropertiesForKeys: nil)
        return (found ?? []).filter { $0.pathExtension == "json" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    /// Saves what this member shared, and says how much was saved and what the API will never take.
    /// What it cannot take now stays.
    func save(with api: API, for member: String) async -> Sent {
        var sent = Sent()
        for file in files {
            guard let link = link(in: file), link.member == member else { continue }
            do {
                if let document = document(of: file) {
                    guard let kind = UploadKind(document) else { throw Failure.otherFile }
                    _ = try await api.upload(document, as: kind)
                    sent.files += 1
                } else {
                    _ = try await api.savePage(
                        link.url, html: link.html, to: link.shelf.map { Shelf(rawValue: $0) })
                    sent.links += 1
                }
            } catch let failure as Failure where failure.isRefusal || failure.status == 0 {
                // Asking again would be refused again, and a copy that is gone is never read.
                sent.refused.append(link.file ?? link.url)
            } catch {
                break
            }
            remove(file)
        }
        return sent
    }

    func count(for member: String) -> Int {
        files.count { link(in: $0)?.member == member }
    }

    /// Deletes what this member shared and is not saved yet.
    func clear(for member: String) {
        for file in files where link(in: file)?.member == member {
            remove(file)
        }
    }

    /// Says who is signed in, and deletes what an earlier member shared, whose sign-in ended by
    /// itself: theirs waited for them alone.
    func belong(to member: String) {
        self.member = member
        for file in files where link(in: file)?.member != member {
            remove(file)
        }
    }

    private func link(in file: URL) -> Link? {
        (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(Link.self, from: $0) }
    }
}

extension Failure {
    /// The API read what was sent and will not take it, today or later (a page that is a bot check
    /// is a 422). A sign-in that ended, the day's limit and a call too many pass, and so do an update
    /// of the app that is due and a fault of the API's.
    var isRefusal: Bool {
        guard let status else { return false }
        return (400..<500).contains(status) && ![401, 403, 408, 426, 429].contains(status)
    }
}

extension API {
    /// Saves a shared page; one the API finds too large is saved by its address.
    func savePage(_ url: String, html: String?) async throws -> SaveResponse {
        do {
            return try await save(url, html: html)
        } catch let failure as Failure where html != nil && failure.isRefusal {
            return try await save(url)
        }
    }
}
