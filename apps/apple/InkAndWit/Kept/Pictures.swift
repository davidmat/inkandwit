import CryptoKit
import Foundation

/// The pictures of the texts kept on this phone (decision 1422), up to a limit: those of what was
/// opened, and of what was read ahead. Each is in a folder of the item or the entry it is of, and
/// they are in no backup, because their sites give them again.
///
/// A reader asks from the screen's own work and the files are read away from it, so a lock guards
/// what is known of them.
nonisolated final class Pictures: @unchecked Sendable {
    static let room = 300 * 1024 * 1024
    /// The most one picture may weigh: what a site sends is not taken into memory without an end.
    static let most = 25_000_000
    /// And one that nobody asked to see yet.
    static let mostAhead = 5_000_000

    private struct Held {
        var size: Int
        var used: Date
    }

    private let folder: URL
    private let room: Int
    /// How a site is asked for a picture. The tests answer it themselves.
    let ask: @Sendable (_ address: URL, _ isAhead: Bool) async throws -> Data?
    private let lock = NSLock()
    /// What is kept, by its path in the folder. Read from the disk when it is first asked about.
    private var index: [String: Held]?
    private var total = 0
    private var turns = 0

    init(
        folder: URL, room: Int = Pictures.room,
        ask: @escaping @Sendable (URL, Bool) async throws -> Data? = PictureAsk.site
    ) {
        self.folder = folder
        self.room = room
        self.ask = ask
    }

    /// Goes up when they stop being this member's: what was asked for before is not kept.
    var turn: Int { lock.withLock { turns } }

    // MARK: One picture

    /// The picture a text names, from the phone or else from where it is, and then kept. A path is
    /// the API's own, which `own` asks.
    @concurrent func picture(
        _ src: String, of owner: String, turn: Int, own: @Sendable (String) async -> Data?
    ) async -> Data? {
        if let held = held(src, of: owner) { return held }
        let found: Data?
        if src.hasPrefix("/") {
            found = await own(src)
        } else if let address = Self.address(src) {
            found = try? await ask(address, false)
        } else {
            found = nil
        }
        guard let found, Self.kind(of: found) != nil else { return nil }
        keep(found, src, of: owner, turn: turn)
        return found
    }

    func held(_ src: String, of owner: String) -> Data? {
        let path = Self.path(src, of: owner)
        return lock.withLock {
            guard known()[path] != nil else { return nil }
            let file = folder.appending(path: path)
            guard let data = try? Data(contentsOf: file) else {
                forget(path)
                return nil
            }
            // The ones shown longest ago go first.
            index?[path]?.used = .now
            try? FileManager.default.setAttributes(
                [.modificationDate: Date.now], ofItemAtPath: file.path(percentEncoded: false))
            return data
        }
    }

    /// Whether it is there, which is no use of it.
    func has(_ src: String, of owner: String) -> Bool {
        lock.withLock { known()[Self.path(src, of: owner)] != nil }
    }

    /// Keeps a picture, and lets those go that were shown longest ago when there is no room. One that
    /// is read ahead takes the place only of what was last used before `since`, so reading ahead never
    /// takes away what it just brought. False when it found no room.
    @discardableResult
    func keep(_ data: Data, _ src: String, of owner: String, turn: Int, since: Date? = nil) -> Bool {
        let path = Self.path(src, of: owner)
        return lock.withLock {
            guard turn == turns else { return false }
            let before = known()[path]?.size ?? 0
            let needed = total - before + data.count - room
            if needed > 0 {
                let others = known().filter { one in
                    one.key != path && since.map { one.value.used < $0 } ?? true
                }
                guard others.values.reduce(0, { $0 + $1.size }) >= needed else { return false }
                var freed = 0
                for (path, held) in others.sorted(by: { $0.value.used < $1.value.used })
                where freed < needed {
                    remove(path)
                    freed += held.size
                }
            }
            let file = folder.appending(path: path)
            do {
                try FileManager.default.createDirectory(
                    at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                // Signing out takes the folder away as well, so it is said each time.
                var folder = folder
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                try? folder.setResourceValues(values)
                try data.write(to: file, options: .atomic)
            } catch {
                return false
            }
            total += data.count - before
            index?[path] = Held(size: data.count, used: .now)
            return true
        }
    }

    // MARK: All of them

    /// How many there are, and the room they take.
    var kept: (count: Int, bytes: Int) {
        lock.withLock { (known().count, total) }
    }

    func clear() {
        lock.withLock {
            turns += 1
            index = [:]
            total = 0
            try? FileManager.default.removeItem(at: folder)
        }
    }

    /// Deletes the pictures of what is on the phone no more.
    func only(_ isThere: (String) -> Bool) {
        let homes = (try? FileManager.default.contentsOfDirectory(
            at: folder, includingPropertiesForKeys: nil)) ?? []
        for home in homes.map(\.lastPathComponent) where !isThere(home) {
            lock.withLock {
                for path in known().keys where path.hasPrefix("\(home)/") { forget(path) }
                try? FileManager.default.removeItem(at: folder.appending(path: home))
            }
        }
    }

    /// Whether all there was to get for this version of a text was asked for. Those that have since
    /// made room for others are not asked for ahead again.
    func isWhole(_ owner: String, version: Double) -> Bool {
        FileManager.default.fileExists(
            atPath: mark(owner, version).path(percentEncoded: false))
    }

    func isWhole(_ owner: String, version: Double, turn: Int) {
        lock.withLock {
            guard turn == turns else { return }
            let mark = mark(owner, version)
            try? FileManager.default.createDirectory(
                at: mark.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? Data().write(to: mark)
        }
    }

    private func mark(_ owner: String, _ version: Double) -> URL {
        folder.appending(path: "\(Self.plain(owner))/whole-\(Int(version))")
    }

    // MARK: Under the lock

    private func known() -> [String: Held] {
        if let index { return index }
        var found: [String: Held] = [:]
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
        let files = FileManager.default
        for home in (try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [] {
            let inside = try? files.contentsOfDirectory(at: home, includingPropertiesForKeys: keys)
            for file in inside ?? [] where !file.lastPathComponent.hasPrefix("whole-") {
                guard let values = try? file.resourceValues(forKeys: Set(keys)) else { continue }
                found["\(home.lastPathComponent)/\(file.lastPathComponent)"] = Held(
                    size: values.fileSize ?? 0, used: values.contentModificationDate ?? .distantPast)
            }
        }
        index = found
        total = found.values.reduce(0) { $0 + $1.size }
        return found
    }

    private func remove(_ path: String) {
        try? FileManager.default.removeItem(at: folder.appending(path: path))
        forget(path)
    }

    private func forget(_ path: String) {
        guard let held = index?.removeValue(forKey: path) else { return }
        total -= held.size
    }

    // MARK: Names

    /// Where a picture of the web is asked for: over HTTPS, as the reader's page does.
    static func address(_ src: String) -> URL? {
        guard var parts = URLComponents(string: src),
            ["http", "https"].contains(parts.scheme?.lowercased()), parts.host?.isEmpty == false
        else { return nil }
        parts.scheme = "https"
        return parts.url
    }

    private static func path(_ src: String, of owner: String) -> String {
        let name = SHA256.hash(data: Data(src.utf8)).map { String(format: "%02x", $0) }.joined()
        return "\(plain(owner))/\(name)"
    }

    /// An id is letters, digits and dashes; anything else in it is no path.
    private static func plain(_ owner: String) -> String {
        let plain = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        return owner.addingPercentEncoding(withAllowedCharacters: plain) ?? "item"
    }

    /// The pictures a text names, each once and in its order: of the web, or a path at the API. What
    /// the text holds itself needs no keeping.
    @concurrent static func named(in text: Data) async -> [String] {
        guard let content = try? JSONSerialization.jsonObject(with: text) as? [String: Any] else {
            return []
        }
        var found: [String] = []
        var seen: Set<String> = []
        func look(_ value: Any) {
            if let list = value as? [Any] { list.forEach(look) }
            guard let block = value as? [String: Any] else { return }
            if block["type"] as? String == "image", let src = block["src"] as? String,
                src.hasPrefix("/") || address(src) != nil, seen.insert(src).inserted
            {
                found.append(src)
            }
            for inside in block.values where inside is [Any] || inside is [String: Any] { look(inside) }
        }
        look(content["blocks"] ?? [])
        return found
    }

    /// What a picture is, by its first bytes. A drawing (SVG) is told by its text.
    static func kind(of data: Data) -> String? {
        let start = [UInt8](data.prefix(12))
        if start.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return "image/png" }
        if start.starts(with: [0xFF, 0xD8, 0xFF]) { return "image/jpeg" }
        if start.starts(with: Array("GIF8".utf8)) { return "image/gif" }
        if start.starts(with: Array("RIFF".utf8)), start.dropFirst(8) == ArraySlice("WEBP".utf8) {
            return "image/webp"
        }
        if start.dropFirst(4).starts(with: Array("ftypavif".utf8)) { return "image/avif" }
        let text = String(decoding: data.prefix(1024), as: UTF8.self)
        return text.contains("<svg") ? "image/svg+xml" : nil
    }
}

/// Asks sites for pictures. One is taken in as it comes, a piece at a time, and let go as soon as it
/// is too large. What the session calls comes one after the other, on a queue of its own.
nonisolated final class PictureAsk: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    /// Nothing when the site has none to give, or a larger one than is taken. Throws when it could
    /// not be asked.
    @Sendable static func site(_ address: URL, isAhead: Bool) async throws -> Data? {
        try await (isAhead ? ahead : now).picture(at: address)
    }

    private static let now = PictureAsk(most: Pictures.most)
    private static let ahead: PictureAsk = {
        let configuration = usual
        #if canImport(Darwin)
            // Low Data Mode, also when it is turned on meanwhile.
            configuration.allowsConstrainedNetworkAccess = false
        #endif
        return PictureAsk(configuration, most: Pictures.mostAhead)
    }()

    /// As the reader's page asks: without cookies, and without saying where the picture stands.
    private static var usual: URLSessionConfiguration {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = 30
        // What is shown is kept by the app itself.
        configuration.urlCache = nil
        configuration.httpAdditionalHeaders = [
            "Accept": "image/avif,image/webp,image/svg+xml,image/*;q=0.8,*/*;q=0.5"
        ]
        return configuration
    }

    private struct Coming {
        var data = Data()
        var answer: CheckedContinuation<Data?, any Error>
    }

    private let most: Int
    private let lock = NSLock()
    private var coming: [Int: Coming] = [:]
    private var session: URLSession!

    init(_ configuration: URLSessionConfiguration = PictureAsk.usual, most: Int) {
        self.most = most
        super.init()
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }

    func picture(at address: URL) async throws -> Data? {
        let task = session.dataTask(with: address)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { answer in
                lock.withLock { coming[task.taskIdentifier] = Coming(answer: answer) }
                task.resume()
            }
        } onCancel: {
            task.cancel()
        }
    }

    /// Answers once. What is refused is so at once, and not when its site has heard of it.
    private func say(_ result: Result<Data?, any Error>, of task: URLSessionTask) {
        lock.withLock { coming.removeValue(forKey: task.taskIdentifier) }?.answer.resume(with: result)
    }

    func urlSession(
        _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
        completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void
    ) {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let length = response.expectedContentLength
        guard (200..<300).contains(status), length <= Int64(most) else {
            say(.success(nil), of: dataTask)
            completionHandler(.cancel)
            return
        }
        lock.withLock { coming[dataTask.taskIdentifier]?.data.reserveCapacity(max(0, Int(length))) }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive piece: Data) {
        let isTooLarge = lock.withLock {
            coming[dataTask.taskIdentifier]?.data.append(piece)
            return (coming[dataTask.taskIdentifier]?.data.count ?? 0) > most
        }
        guard isTooLarge else { return }
        say(.success(nil), of: dataTask)
        dataTask.cancel()
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?
    ) {
        let data = lock.withLock { coming[task.taskIdentifier]?.data }
        say(error.map { .failure($0) } ?? .success(data), of: task)
    }
}
