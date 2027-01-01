import Foundation

/// The links shared without a connection, kept in the App Group until the app next opens. Each is
/// a file of its own, so the share sheet and the app never write the same one.
struct Waiting {
    struct Link: Codable, Equatable {
        var url: String
        var html: String?
        /// Whose library it is for: another member who signs in on this phone gets none of it.
        var member: String
    }

    static let shared = Waiting(group: AppEnvironment.group)

    /// Above this many bytes in all, a page waits by its address alone.
    static let roomForPages = 100 * 1024 * 1024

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
    func keep(_ url: String, html: String?) -> Bool {
        guard let member else { return false }
        let held = files.reduce(0) { sum, file in
            sum + ((try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        }
        let page = held + (html?.utf8.count ?? 0) > Self.roomForPages ? nil : html
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            // The time first, so they are saved in the order they were shared.
            let name = "\(Int(Date.now.timeIntervalSince1970 * 1000))-\(UUID().uuidString).json"
            try JSONEncoder().encode(Link(url: url, html: page, member: member)).write(
                to: folder.appending(path: name),
                options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            return true
        } catch {
            return false
        }
    }

    private var files: [URL] {
        let found = try? FileManager.default.contentsOfDirectory(
            at: folder, includingPropertiesForKeys: nil)
        return (found ?? []).filter { $0.pathExtension == "json" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    /// Saves what this member shared, and says how many were saved and which the API will never
    /// take. What it cannot take now stays.
    func save(with api: API, for member: String) async -> (saved: Int, refused: [String]) {
        var (saved, refused) = (0, [String]())
        for file in files {
            guard let link = link(in: file), link.member == member else { continue }
            do {
                _ = try await api.savePage(link.url, html: link.html)
                saved += 1
            } catch let failure as Failure where failure.isRefusal {
                // Asking again would be refused again.
                refused.append(link.url)
            } catch {
                break
            }
            try? FileManager.default.removeItem(at: file)
        }
        return (saved, refused)
    }

    func count(for member: String) -> Int {
        files.count { link(in: $0)?.member == member }
    }

    /// Deletes what this member shared and is not saved yet.
    func clear(for member: String) {
        for file in files where link(in: file)?.member == member {
            try? FileManager.default.removeItem(at: file)
        }
    }

    /// Says who is signed in, and deletes what an earlier member shared, whose sign-in ended by
    /// itself: theirs waited for them alone.
    func belong(to member: String) {
        self.member = member
        for file in files where link(in: file)?.member != member {
            try? FileManager.default.removeItem(at: file)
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
