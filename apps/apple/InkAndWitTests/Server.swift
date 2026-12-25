import Foundation

@testable import InkAndWit

/// A small library behind the API's own answers, which can be out of reach.
final class Server: Transport {
    struct Asked {
        var method: String
        var path: String
        var headers: [String: String]
        var body: [String: Any]
    }

    var isAway = false
    var member = "ada"
    var items: [String: Item] = [:]
    var highlights: [String: Highlight] = [:]
    var notes: [String: Note] = [:]
    var gone: [SyncGone] = []
    /// Answers a request before the library does.
    var instead: (Asked) -> (String, Int)? = { _ in nil }
    private(set) var asked: [Asked] = []
    private var made = 0

    /// The changes it was sent.
    var changes: [Asked] {
        asked.filter { $0.method != "GET" && !$0.path.hasSuffix("/opened") }
    }

    func library(_ kept: Kept = Kept.inMemory()) -> Library {
        let library = Library(
            api: API(base: URL(string: "https://api.example")!, transport: self), kept: kept)
        library.api.token = "app.secret"
        return library
    }

    func save(_ id: String, _ shelf: Shelf = .reading, title: String? = nil, created: Double = 1) {
        items[id] = Item(
            id: id, type: .article, url: "https://example.com/\(id)", title: title ?? "Item \(id)",
            author: nil, publishedOn: nil, site: "example.com", language: nil, status: .ready,
            error: nil, shelf: shelf, shelfChangedAt: created, shelfChangedBy: .system,
            touchedAt: created, resurfaced: false, progress: .unread, readingOffset: nil,
            readingFraction: 0, mediaPosition: nil, mediaPlaces: [], page: nil, triageScore: nil,
            notForPublication: false, doNotProcess: false, enrichment: .done, createdAt: created,
            updatedAt: created)
    }

    func send(_ request: URLRequest) async throws -> (Data, Int) {
        if isAway { throw URLError(.notConnectedToInternet) }
        let url = request.url!
        let sent = request.httpBody.flatMap {
            try? JSONSerialization.jsonObject(with: $0) as? [String: Any]
        }
        let one = Asked(
            method: request.httpMethod ?? "GET", path: url.path(),
            headers: request.allHTTPHeaderFields ?? [:], body: sent ?? [:])
        asked.append(one)
        if let (body, status) = instead(one) { return (Data(body.utf8), status) }
        return answer(one, isFirst: url.query() == nil)
    }

    private func answer(_ asked: Asked, isFirst: Bool) -> (Data, Int) {
        let parts = asked.path.split(separator: "/").map(String.init)
        let id = parts.count > 1 ? parts[1] : ""
        switch (asked.method, parts[0], parts.last!) {
        case ("GET", "me", _): return json(Me(id: member, name: member, admin: false))
        case ("GET", "up-next", _): return json(UpNext(entries: []))
        case ("GET", "sync", _):
            return json(
                SyncPage(
                    items: Array(items.values),
                    texts: items.keys.map { SyncText(itemId: $0, updatedAt: 1) },
                    highlights: Array(highlights.values), notes: Array(notes.values), gone: gone,
                    first: isFirst, last: isFirst, cursor: "log.\(self.asked.count)", more: false))
        case ("GET", "items", "content"): return (Data(#"{"itemId":"\#(id)"}"#.utf8), 200)
        case ("GET", "items", "enrichment"):
            return json(
                ItemEnrichment(
                    itemId: id, summary: "In short", keyPoints: [], whyItMatters: nil, tags: [],
                    topics: []))
        case ("GET", "items", "highlights"):
            return json(
                ItemHighlights(
                    highlights: highlights.values.filter { $0.itemId == id },
                    notes: notes.values.filter { $0.itemId == id }))
        case ("PUT", "items", "shelf"):
            items[id]?.shelf = Shelf(rawValue: asked.body["shelf"] as? String ?? "")
            return item(id)
        case ("PUT", "items", "progress"):
            items[id]?.readingOffset = asked.body["offset"] as? Int
            return item(id)
        case ("POST", "items", "highlights"):
            made += 1
            let place = asked.body["position"] as? [String: Int] ?? [:]
            let highlight = Highlight(
                id: "api-\(made)", itemId: id, kind: .text,
                quote: asked.body["quote"] as? String ?? "", prefix: "", suffix: "",
                position: Position(start: place["start"] ?? 0, end: place["end"] ?? 0), time: nil,
                rects: nil, capture: nil, createdAt: 5, updatedAt: 5)
            highlights[highlight.id] = highlight
            return json(HighlightCreated(highlight: highlight, note: nil), 201)
        case ("POST", "notes", _):
            let target = asked.body["targetId"] as? String ?? ""
            guard let highlight = highlights[target] else { return (Data(), 404) }
            made += 1
            let note = Note(
                id: "api-\(made)", itemId: highlight.itemId, targetType: .highlight,
                targetId: target, body: asked.body["body"] as? String ?? "", createdAt: 5,
                updatedAt: 5)
            notes[note.id] = note
            return json(note, 201)
        case ("PATCH", "notes", _):
            notes[id]?.body = asked.body["body"] as? String ?? ""
            return notes[id].map { json($0) } ?? (Data(), 404)
        case ("DELETE", "items", _):
            items[id] = nil
            return (Data(), 204)
        case ("DELETE", "highlights", _):
            highlights[id] = nil
            return (Data(), 204)
        case ("DELETE", _, _): return (Data(), 204)
        default: return item(id)
        }
    }

    private func item(_ id: String) -> (Data, Int) {
        items[id].map { json($0) } ?? (Data(#"{"error":"not found"}"#.utf8), 404)
    }

    private func json(_ value: some Encodable, _ status: Int = 200) -> (Data, Int) {
        ((try? JSONEncoder().encode(value)) ?? Data(), status)
    }
}
