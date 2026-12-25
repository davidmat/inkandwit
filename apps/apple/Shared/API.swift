import Foundation
import UniformTypeIdentifiers

/// What carries a request to the API and its answer back. The tests and the demo library stand in.
protocol Transport {
    func send(_ request: URLRequest) async throws -> (Data, Int)
    /// Sends a file as the body, read from the disk as it goes: a share sheet has little memory.
    func send(_ request: URLRequest, file: URL) async throws -> (Data, Int)
}

extension Transport {
    func send(_ request: URLRequest, file: URL) async throws -> (Data, Int) {
        try await send(request)
    }
}

struct NetworkTransport: Transport {
    private let session: URLSession

    init() {
        // Nothing of a library is left in a shared cache or in cookies: the token is the session.
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.timeoutIntervalForRequest = 30
        session = URLSession(configuration: configuration)
    }

    func send(_ request: URLRequest) async throws -> (Data, Int) {
        let (data, response) = try await session.data(for: request)
        return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }

    func send(_ request: URLRequest, file: URL) async throws -> (Data, Int) {
        let (data, response) = try await session.upload(for: request, fromFile: file)
        return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }
}

/// A failure as a sentence of the app's (decision 906), never a status number or the system's words.
struct Failure: LocalizedError, Equatable {
    var words: String
    var status: Int?

    var errorDescription: String? { words }
    var isOffline: Bool { status == nil }

    static let unreachable = Failure(
        words: "Ink & Wit could not be reached. Check your connection.")
    static let otherFile = Failure(words: "Only PDF and EPUB files can be saved.", status: 415)
    static func unanswered(_ status: Int) -> Failure {
        Failure(words: "Ink & Wit could not answer just now.", status: status)
    }
}

/// The API, as the contract in packages/schema has it.
final class API {
    let base: URL
    private let transport: Transport
    var token: String?
    /// The session ended elsewhere: signed out in Membership, or run out.
    var onSessionEnded: () -> Void = {}

    init(base: URL = AppEnvironment.api, transport: Transport = NetworkTransport()) {
        self.base = base
        self.transport = transport
    }

    // MARK: Sign-in

    func session(code: String, verifier: String) async throws -> AppSession {
        try await send("POST", ["app", "sessions"], body: ["code": code, "verifier": verifier])
    }

    func endSession() async throws { try await run("DELETE", ["app", "sessions"]) }

    func me() async throws -> Me { try await send("GET", ["me"]) }

    // MARK: The Library

    static let page = 50

    func items(shelf: Shelf? = nil, before: String? = nil) async throws -> ItemList {
        try await send(
            "GET", ["items"],
            query: ["shelf": shelf?.rawValue, "before": before, "limit": String(Self.page)])
    }

    func shelves() async throws -> ShelfCounts { try await send("GET", ["shelves"]) }
    func upNext() async throws -> UpNext { try await send("GET", ["up-next"]) }
    func item(_ id: String) async throws -> Item { try await send("GET", ["items", id]) }

    /// Saves a link, with the page as it was shown when the member shared it from there.
    func save(_ url: String, html: String? = nil) async throws -> SaveResponse {
        try await send("POST", ["items"], body: ["url": url, "html": html].compactMapValues { $0 })
    }

    /// The largest file the API takes (`MAX_UPLOAD_BYTES` in packages/schema).
    static let maxUpload = 95 * 1024 * 1024

    func upload(_ file: URL, as kind: UploadKind) async throws -> SaveResponse {
        let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize
        guard let size, size > 0 else {
            throw Failure(words: "This file could not be read.", status: 0)
        }
        guard size <= Self.maxUpload else {
            throw Failure(words: "This file is too large. A file can be up to 95 MB.", status: 413)
        }
        let data = try await data(
            "POST", ["uploads"], query: ["name": String(file.lastPathComponent.prefix(300))],
            file: (file, kind.rawValue))
        return try answer(data)
    }

    func move(_ id: String, to shelf: Shelf) async throws -> Item {
        try await send("PUT", ["items", id, "shelf"], body: ["shelf": shelf.rawValue])
    }

    func delete(_ id: String) async throws { try await run("DELETE", ["items", id]) }
    func restore(_ id: String) async throws { try await run("POST", ["items", id, "restore"]) }

    func search(_ words: String) async throws -> SearchResponse {
        try await send("GET", ["search"], query: ["q": words])
    }

    // MARK: Reading

    /// Opening counts as a touch, and brings back an item the Librarian resurfaced.
    func opened(_ id: String) async throws -> Item { try await send("POST", ["items", id, "opened"]) }

    /// The content as it was sent: the reader's page draws it, and Swift reads none of it.
    func content(_ id: String) async throws -> Data { try await data("GET", ["items", id, "content"]) }

    /// A picture kept with an item, at the path its text names.
    func asset(path: String) async throws -> Data {
        try await data("GET", path.split(separator: "/").map { String($0).removingPercentEncoding ?? "" })
    }

    func highlights(_ id: String) async throws -> ItemHighlights {
        try await send("GET", ["items", id, "highlights"])
    }

    func enrichment(_ id: String) async throws -> ItemEnrichment {
        try await send("GET", ["items", id, "enrichment"])
    }

    func saveProgress(_ id: String, offset: Int, fraction: Double) async throws -> Item {
        struct Body: Encodable {
            var offset: Int
            var fraction: Double
        }
        return try await send(
            "PUT", ["items", id, "progress"], body: Body(offset: offset, fraction: fraction))
    }

    func highlight(_ id: String, _ selection: Selection) async throws -> HighlightCreated {
        try await send("POST", ["items", id, "highlights"], body: selection)
    }

    func removeHighlight(_ id: String) async throws { try await run("DELETE", ["highlights", id]) }

    func addNote(to highlight: String, _ body: String) async throws -> Note {
        try await send(
            "POST", ["notes"], body: ["targetType": "highlight", "targetId": highlight, "body": body])
    }

    func editNote(_ id: String, _ body: String) async throws -> Note {
        try await send("PATCH", ["notes", id], body: ["body": body])
    }

    func removeNote(_ id: String) async throws { try await run("DELETE", ["notes", id]) }

    // MARK: Asking

    private func send<Answer: Decodable>(
        _ method: String, _ path: [String], query: [String: String?] = [:],
        body: (any Encodable)? = nil
    ) async throws -> Answer {
        try answer(await data(method, path, query: query, body: body))
    }

    private func answer<Answer: Decodable>(_ data: Data) throws -> Answer {
        do {
            return try JSONDecoder().decode(Answer.self, from: data)
        } catch {
            throw Failure.unanswered(200)
        }
    }

    private func run(_ method: String, _ path: [String]) async throws {
        _ = try await data(method, path)
    }

    private func data(
        _ method: String, _ path: [String], query: [String: String?] = [:],
        body: (any Encodable)? = nil, file: (url: URL, type: String)? = nil
    ) async throws -> Data {
        var request = URLRequest(url: address(path, query))
        request.httpMethod = method
        let sent = token
        if let sent { request.setValue("Bearer \(sent)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.httpBody = try JSONEncoder().encode(body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let data: Data
        let status: Int
        do {
            if let file {
                request.setValue(file.type, forHTTPHeaderField: "Content-Type")
                (data, status) = try await transport.send(request, file: file.url)
            } else {
                (data, status) = try await transport.send(request)
            }
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            throw Failure.unreachable
        }
        if (200..<300).contains(status) { return data }
        // Of a session this app no longer holds, an answer says nothing about the one it has now.
        if status == 401, sent != nil, sent == token { onSessionEnded() }
        let said = try? JSONDecoder().decode(ApiError.self, from: data)
        throw said.map { Failure(words: $0.error, status: status) } ?? .unanswered(status)
    }

    /// Each part of the path is one part, whatever an id holds.
    func address(_ path: [String], _ query: [String: String?] = [:]) -> URL {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        var parts = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        parts.percentEncodedPath =
            "/"
            + path.map { $0.addingPercentEncoding(withAllowedCharacters: allowed) ?? "" }
            .joined(separator: "/")
        let asked = query.compactMap { name, value in
            value.map { "\(name)=\($0.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")" }
        }
        if !asked.isEmpty { parts.percentEncodedQuery = asked.sorted().joined(separator: "&") }
        return parts.url!
    }
}

/// The kinds of file a library takes, by media type (`UPLOAD_TYPES` in packages/schema).
nonisolated enum UploadKind: String, CaseIterable, Sendable {
    case pdf = "application/pdf"
    case epub = "application/epub+zip"

    var type: UTType { self == .pdf ? .pdf : .epub }

    init?(_ file: URL) {
        guard let kind = Self.allCases.first(where: { $0.type.preferredFilenameExtension == file.pathExtension.lowercased() })
        else { return nil }
        self = kind
    }
}

/// A passage of an item's text, as the reader's page describes it.
nonisolated struct Selection: Codable, Hashable, Sendable {
    var quote: String
    var prefix: String
    var suffix: String
    var position: Position
}
