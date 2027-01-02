import Foundation
import UniformTypeIdentifiers

/// What carries a request to the API and its answer back. The tests and the demo library stand in.
protocol Transport {
    func send(_ request: URLRequest) async throws -> (Data, Int)
    /// Sends a file as the body, read from the disk as it goes: a share sheet has little memory.
    func send(_ request: URLRequest, file: URL) async throws -> (Data, Int)
    /// Reads a file onto the disk, which the caller then owns.
    func download(_ request: URLRequest) async throws -> (URL, Int)
    /// An answer that is still being written, line by line as it comes.
    func lines(_ request: URLRequest, each: (String) -> Void) async throws
}

extension Transport {
    func lines(_ request: URLRequest, each: (String) -> Void) async throws {
        let (data, status) = try await send(request)
        guard status == 200 else { throw Failure.unanswered(status) }
        String(decoding: data, as: UTF8.self).split(separator: "\n").forEach { each(String($0)) }
    }

    func send(_ request: URLRequest, file: URL) async throws -> (Data, Int) {
        try await send(request)
    }

    func download(_ request: URLRequest) async throws -> (URL, Int) {
        let (data, status) = try await send(request)
        let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try data.write(to: file)
        return (file, status)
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

    func download(_ request: URLRequest) async throws -> (URL, Int) {
        let (file, response) = try await session.download(for: request)
        return (file, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }

    func lines(_ request: URLRequest, each: (String) -> Void) async throws {
        let (bytes, response) = try await session.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw Failure.unanswered(status) }
        for try await line in bytes.lines { each(line) }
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
        words: String(localized: "Ink & Wit could not be reached. Check your connection."))
    static let otherFile = Failure(
        words: String(localized: "Only PDF, EPUB, Markdown and text files can be saved."), status: 415)
    /// The share sheet takes no texts: the system hands them over as words, in which it looks for links.
    static let otherShared = Failure(
        words: String(localized: "Only PDF and EPUB files can be saved."), status: 415)
    /// This version of the app is older than the oldest one the API still serves (decision 1391).
    static let tooOld = Failure(
        words: String(localized: "This version of Ink & Wit is too old. Update the app to go on."),
        status: 426)
    var isTooOld: Bool { status == Self.tooOld.status }

    static func unanswered(_ status: Int) -> Failure {
        status == tooOld.status
            ? tooOld
            : Failure(words: String(localized: "Ink & Wit could not answer just now."), status: status)
    }
}

/// The API, as the contract in packages/schema has it.
final class API {
    let base: URL
    private let transport: Transport
    var token: String?
    /// The session ended elsewhere: signed out in Membership, or run out.
    var onSessionEnded: () -> Void = {}
    /// Whether the API still serves this version of the app, said with each answer that shows it.
    var onServed: (Bool) -> Void = { _ in }

    init(base: URL = AppEnvironment.api, transport: Transport = NetworkTransport()) {
        self.base = base
        self.transport = transport
    }

    // MARK: Sign-in

    /// The same API for another session, whose end says nothing about this one.
    func with(token: String) -> API {
        let other = API(base: base, transport: transport)
        other.token = token
        return other
    }

    /// What the page for signing in offers: whether anybody can make an account now.
    func signInOffer() async throws -> SignInOffer { try await send("GET", ["auth", "ways"]) }

    func session(code: String, verifier: String) async throws -> AppSession {
        try await send("POST", ["app", "sessions"], body: ["code": code, "verifier": verifier])
    }

    func endSession() async throws { try await run("DELETE", ["app", "sessions"]) }

    func me() async throws -> Me { try await send("GET", ["me"]) }

    // MARK: The Library

    func upNext() async throws -> UpNext { try await send("GET", ["up-next"]) }
    func item(_ id: String) async throws -> Item { try await send("GET", ["items", id]) }

    /// Saves a link, with the page as it was shown when the member shared it from there.
    func save(_ url: String, html: String? = nil) async throws -> SaveResponse {
        try await send("POST", ["items"], body: ["url": url, "html": html].compactMapValues { $0 })
    }

    /// The largest file the API takes (`MAX_UPLOAD_BYTES` in packages/schema).
    nonisolated static let maxUpload = 95 * 1024 * 1024

    func upload(_ file: URL, as kind: UploadKind) async throws -> SaveResponse {
        let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize
        guard let size, size > 0 else {
            throw Failure(words: String(localized: "This file could not be read."), status: 0)
        }
        guard size <= kind.most else {
            throw Failure(words: kind.tooLarge, status: 413)
        }
        let data = try await data(
            "POST", ["uploads"], query: ["name": String(file.lastPathComponent.prefix(300))],
            file: (file, kind.rawValue))
        return try await answer(data, to: ("POST", ["uploads"]))
    }

    func search(_ words: String) async throws -> SearchResponse {
        try await send("GET", ["search"], query: ["q": words])
    }

    // MARK: Reading

    /// The content as it was sent: the reader's page draws it, and Swift reads none of it.
    func content(_ id: String, patience: TimeInterval? = nil) async throws -> Data {
        try await data("GET", ["items", id, "content"], patience: patience)
    }

    /// A picture kept with an item, at the path its text names.
    func asset(path: String) async throws -> Data {
        try await data("GET", path.split(separator: "/").map { String($0).removingPercentEncoding ?? "" })
    }

    func highlights(_ id: String) async throws -> ItemHighlights {
        try await send("GET", ["items", id, "highlights"])
    }

    func enrichment(_ id: String, patience: TimeInterval? = nil) async throws -> ItemEnrichment {
        try await send("GET", ["items", id, "enrichment"], patience: patience)
    }

    /// Where a PDF's text is on its pages, as it was sent: the reader's page reads it.
    func layout(_ id: String) async throws -> Data { try await data("GET", ["items", id, "layout"]) }

    /// Reads an item's file onto the disk.
    func file(_ id: String) async throws -> URL {
        let request = question("GET", ["items", id, "file"])
        let (file, status) = try await reach { try await transport.download(request) }
        if (200..<300).contains(status) {
            onServed(true)
            return file
        }
        let said = (try? Data(contentsOf: file)) ?? Data()
        try? FileManager.default.removeItem(at: file)
        throw refused(said, status, sent: request)
    }

    /// The request for the file of an item, when that is what this address is. The session goes to
    /// no other address.
    func ownFile(_ address: URL, of id: String) -> URLRequest? {
        let own = question("GET", ["items", id, "file"])
        return own.url == address ? own : nil
    }

    func media(_ id: String) async throws -> ItemMedia { try await send("GET", ["items", id, "media"]) }

    // MARK: Feeds

    /// An entry's text as it was sent. `origin` is the feed's, the page's, or as the source has it
    /// (`auto`): a page nobody asked for yet is read by the API meanwhile.
    func entryContent(_ id: String, origin: String) async throws -> Data {
        try await data("GET", ["entries", id, "content"], query: ["origin": origin])
    }

    func connectors() async throws -> ConnectorList { try await send("GET", ["connectors"]) }

    /// What an address leads to, before anything is subscribed to.
    func discover(_ kind: String, _ settings: [String: String]) async throws -> SourceDiscovery {
        try await send(
            "POST", ["sources", "discover"], body: Subscription(kind: kind, settings: settings))
    }

    func subscribe(_ kind: String, _ settings: [String: String]) async throws -> SyncSource {
        try await send("POST", ["sources"], body: Subscription(kind: kind, settings: settings))
    }

    func unsubscribe(_ source: String) async throws { try await run("DELETE", ["sources", source]) }

    /// Has a feed made of a page that names none (decision 1012), to choose as one that was found.
    func makeSource(_ kind: String, _ settings: [String: String]) async throws -> SourceDiscovery {
        try await send(
            "POST", ["sources", "make"], body: Subscription(kind: kind, settings: settings),
            patience: 120)
    }

    /// Sets a source's name, folder or what opens first. Nothing clears a name or a folder.
    func change(source: String, _ change: [String: String?]) async throws -> SyncSource {
        try await send("PATCH", ["sources", source], body: change)
    }

    func check(source: String) async throws { try await run("POST", ["sources", source, "check"]) }

    /// Subscribes to what a list from another reader holds.
    func importSources(_ kind: String, _ list: URL) async throws -> SourceImport {
        try await answer(
            data(
                "POST", ["sources", "import"], query: ["kind": kind], file: (list, "text/xml")),
            to: ("POST", ["sources", "import"]))
    }

    private struct Subscription: Encodable {
        var kind: String
        var settings: [String: String]
    }

    // MARK: The Librarian

    func bulletin(history: Bool, before: String? = nil) async throws -> CardList {
        try await send(
            "GET", ["bulletin"], query: ["history": history ? "true" : nil, "before": before])
    }

    /// The board had these on screen, so they are new no longer.
    func saw(_ cards: [String]) async throws {
        try await run("POST", ["cards", "seen"], body: ["ids": cards])
    }

    func act(on card: String, _ action: String) async throws -> CardActed {
        try await send("POST", ["cards", card, "act"], body: ["action": action])
    }

    func dismiss(_ card: String) async throws -> Card {
        try await send("POST", ["cards", card, "dismiss"])
    }

    func chat() async throws -> ChatHistory { try await send("GET", ["chat"]) }

    func say(_ words: String, about card: String?) async throws -> ChatSent {
        try await send(
            "POST", ["chat"], body: ["body": words, "cardId": card].compactMapValues { $0 })
    }

    /// Gives an answer as it is written, each time as it stands, until it is whole or the
    /// connection ends: it is kept by the API, so nothing is lost with a connection.
    func follow(_ answer: String, each: (ChatMessage) -> Void) async throws {
        var request = question("GET", ["chat", answer, "stream"])
        // The Librarian can read for a while without a word.
        request.timeoutInterval = 120
        try await transport.lines(request) { line in
            guard line.hasPrefix("data: ") else { return }
            let data = Data(line.dropFirst(6).utf8)
            if let message = try? JSONDecoder().decode(ChatMessage.self, from: data) {
                each(message)
            }
        }
    }

    /// Makes a page of the Encyclopedia of an answer.
    func savePage(of answer: String) async throws -> ChatSaved {
        try await send("POST", ["chat", answer, "page"])
    }

    // MARK: The Encyclopedia

    func encyclopedia() async throws -> EncyclopediaIndex {
        try await send("GET", ["encyclopedia"])
    }

    func pages(before: String?) async throws -> PageList {
        try await send("GET", ["pages"], query: ["limit": "200", "before": before])
    }

    func page(_ id: String) async throws -> Page { try await send("GET", ["pages", id]) }

    /// Says that a page was opened. The API counts it once a day.
    func opened(page: String) async throws { try await run("POST", ["pages", page, "opened"]) }

    func comment(on page: String, _ comment: NewComment) async throws {
        try await run("POST", ["pages", page, "comments"], body: comment)
    }

    func reply(to comment: String, _ words: String) async throws {
        try await run("POST", ["comments", comment, "replies"], body: ["body": words])
    }

    /// Undoes something the Librarian did.
    func undo(_ activity: String) async throws {
        try await run("POST", ["activity", activity, "undo"])
    }

    func addNote(to page: String, _ words: String) async throws {
        try await run(
            "POST", ["notes"], body: ["targetType": "page", "targetId": page, "body": words])
    }

    func editNote(_ id: String, _ words: String) async throws {
        try await run("PATCH", ["notes", id], body: ["body": words])
    }

    func removeNote(_ id: String) async throws { try await run("DELETE", ["notes", id]) }

    // MARK: Asking

    func send<Answer: Decodable & Sendable>(
        _ method: String, _ path: [String], query: [String: String?] = [:],
        body: (any Encodable)? = nil, headers: [String: String] = [:],
        patience: TimeInterval? = nil
    ) async throws -> Answer {
        try await answer(
            data(
                method, path, query: query, body: body, headers: headers, patience: patience),
            to: (method, path))
    }

    private func answer<Answer: Decodable & Sendable>(
        _ data: Data, to asked: (method: String, path: [String])
    ) async throws -> Answer {
        do {
            return try await Self.read(Answer.self, data)
        } catch {
            Faults.shared.note(.answer(asked.method, asked.path))
            throw Failure.unanswered(200)
        }
    }

    /// Away from the screen's own work: a page of a library is large.
    @concurrent private nonisolated static func read<Answer: Decodable & Sendable>(
        _ type: Answer.Type, _ data: Data
    ) async throws -> Answer {
        try JSONDecoder().decode(type, from: data)
    }

    func run(
        _ method: String, _ path: [String], query: [String: String?] = [:],
        body: (any Encodable)? = nil, headers: [String: String] = [:]
    ) async throws {
        _ = try await data(method, path, query: query, body: body, headers: headers)
    }

    private func data(
        _ method: String, _ path: [String], query: [String: String?] = [:],
        body: (any Encodable)? = nil, headers: [String: String] = [:],
        file: (url: URL, type: String)? = nil, patience: TimeInterval? = nil
    ) async throws -> Data {
        var request = question(method, path, query: query, headers: headers)
        if let patience { request.timeoutInterval = patience }
        if let body {
            request.httpBody = try JSONEncoder().encode(body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let file { request.setValue(file.type, forHTTPHeaderField: "Content-Type") }
        let asked = request
        let (data, status) = try await reach { () async throws -> (Data, Int) in
            if let file { return try await transport.send(asked, file: file.url) }
            guard method == "GET" else { return try await transport.send(asked) }
            return try await twice { try await transport.send(asked) }
        }
        if (200..<300).contains(status) {
            onServed(true)
            return data
        }
        throw refused(data, status, sent: asked)
    }

    private func question(
        _ method: String, _ path: [String], query: [String: String?] = [:],
        headers: [String: String] = [:]
    ) -> URLRequest {
        var request = URLRequest(url: address(path, query))
        request.httpMethod = method
        request.setValue(AppVersion.this.named, forHTTPHeaderField: AppVersion.header)
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        return request
    }

    /// Asks once more when a question that changes nothing got no answer for a reason of a moment: a
    /// connection that iOS held open and the network had closed, or a fault on the way to the API.
    private func twice(_ ask: () async throws -> (Data, Int)) async throws -> (Data, Int) {
        do {
            let (data, status) = try await ask()
            guard (502...504).contains(status) else { return (data, status) }
        } catch let error as URLError where error.code == .networkConnectionLost {
            // Asked again below.
        }
        try await Task.sleep(for: .milliseconds(400))
        return try await ask()
    }

    private func reach<Answer>(_ ask: () async throws -> Answer) async throws -> Answer {
        do {
            return try await ask()
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            throw Failure.unreachable
        }
    }

    private func refused(_ data: Data, _ status: Int, sent: URLRequest) -> Failure {
        // Of a session this app no longer holds, an answer says nothing about the one it has now.
        if status == 401, let token,
            sent.value(forHTTPHeaderField: "Authorization") == "Bearer \(token)"
        {
            onSessionEnded()
        }
        if status == Failure.tooOld.status {
            onServed(false)
            return .tooOld
        }
        let said = try? JSONDecoder().decode(ApiError.self, from: data)
        return said.map { Failure(words: heard($0.error), status: status) } ?? .unanswered(status)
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

/// A passage of an Encyclopedia page, with the words around it.
nonisolated struct Passage: Codable, Hashable, Sendable {
    var quote: String
    var prefix: String
    var suffix: String
}

/// What a member says about a page, or about a passage of it.
nonisolated struct NewComment: Encodable, Sendable {
    var kind: CommentKind
    var mark: CommentMark?
    var body: String
    var passage: Passage?
}

/// The kinds of file a library takes, by media type (`UPLOAD_TYPES` and `UPLOAD_TEXT_TYPES` in
/// packages/schema).
nonisolated enum UploadKind: String, CaseIterable, Sendable {
    case pdf = "application/pdf"
    case epub = "application/epub+zip"
    case markdown = "text/markdown"
    case text = "text/plain"

    /// What the share sheet takes as a file. A text another app shares comes as words.
    static let documents: [UploadKind] = [.pdf, .epub]

    var type: UTType {
        switch self {
        case .pdf: .pdf
        case .epub: .epub
        case .markdown: UTType(filenameExtension: "md") ?? .plainText
        case .text: .plainText
        }
    }

    var endings: [String] {
        switch self {
        case .pdf: ["pdf"]
        case .epub: ["epub"]
        case .markdown: ["md", "markdown"]
        case .text: ["txt"]
        }
    }

    /// The largest file of its kind that the API takes, in bytes.
    var most: Int {
        switch self {
        case .pdf: 80 * 1024 * 1024
        case .epub: API.maxUpload
        case .markdown, .text: 10 * 1024 * 1024
        }
    }

    var tooLarge: String {
        let megabytes = most / 1024 / 1024
        return switch self {
        case .pdf: String(localized: "This file is too large. A PDF can be up to \(megabytes) MB.")
        case .epub: String(localized: "This file is too large. An EPUB can be up to \(megabytes) MB.")
        case .markdown, .text:
            String(localized: "This file is too large. A text can be up to \(megabytes) MB.")
        }
    }

    init?(_ file: URL) {
        let ending = file.pathExtension.lowercased()
        guard let kind = Self.allCases.first(where: { $0.endings.contains(ending) }) else { return nil }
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
