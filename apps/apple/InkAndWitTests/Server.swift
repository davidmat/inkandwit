import Foundation

@testable import InkAndWit

/// A small library behind the API's own answers, which can be out of reach.
final class Server: Transport {
    struct Asked {
        var method: String
        var path: String
        var query: String
        var headers: [String: String]
        var body: [String: Any]
    }

    var isAway = false
    var member = "ada"
    var items: [String: Item] = [:]
    var highlights: [String: Highlight] = [:]
    var notes: [String: Note] = [:]
    var collections: [String: LibraryCollection] = [:]
    /// What is in them, by the Collection and the item.
    var filed: [String: CollectionItem] = [:]
    var suggested: [String] = []
    var sources: [String: SyncSource] = [:]
    var entries: [String: Entry] = [:]
    var gone: [SyncGone] = []
    /// Answers a request before the library does.
    var instead: (Asked) -> (String, Int)? = { _ in nil }
    private(set) var asked: [Asked] = []
    /// What a stream says, one line after the other. The connection then ends.
    var streamed: [String] = []
    private var made = 0

    /// The changes it was sent.
    var changes: [Asked] {
        asked.filter { $0.method != "GET" && !$0.path.hasSuffix("/opened") }
    }

    func library(_ kept: Kept = Kept.inMemory(), files: Files = .temporary()) -> Library {
        let library = Library(
            api: API(base: URL(string: "https://api.example")!, transport: self), kept: kept,
            files: files)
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

    func collect(_ id: String, _ name: String, _ items: [String] = [], created: Double = 1) {
        collections[id] = LibraryCollection(
            id: id, name: name, notForPublication: false, createdAt: created, updatedAt: created)
        for (at, item) in items.enumerated() { file(item, in: id, at: created + Double(at)) }
    }

    func file(_ item: String, in collection: String, at created: Double) {
        filed["\(collection) \(item)"] = CollectionItem(
            id: "\(collection) \(item)", collectionId: collection, itemId: item, createdAt: created)
    }

    private func items(in collection: String) -> [String] {
        filed.values.filter { $0.collectionId == collection }.map(\.itemId)
    }

    func subscribe(_ id: String, folder: String? = nil, content: SourceContent = .auto) {
        sources[id] = SyncSource(
            id: id, kind: "feed", address: "https://\(id).example/feed", title: "Source \(id)",
            feedTitle: nil, folder: folder, content: content, iconUrl: nil, siteUrl: nil,
            settings: [:], status: .ok, error: nil, lastCheckedAt: 1, nextCheckAt: 2, createdAt: 1,
            updatedAt: 1)
    }

    func publish(
        _ id: String, in source: String, at arrived: Double = 1, kind: ContentKind = .full,
        expires: Double = .greatestFiniteMagnitude
    ) {
        entries[id] = Entry(
            id: id, sourceId: source, sourceTitle: nil, url: "https://example.com/\(id)",
            title: "Entry \(id)", author: nil, publishedAt: arrived, summary: nil, state: .unread,
            itemId: nil, readAt: nil, contentKind: kind, image: nil, expiresAt: expires,
            createdAt: arrived, updatedAt: arrived)
    }

    /// An entry's text, as the API answers it.
    static func text(_ id: String, _ origin: String, words: Int = 3) -> String {
        """
        {"entryId":"\(id)","origin":"\(origin)","blocks":[],"words":\(words),"feed":true,\
        "page":"possible","pageError":null,"enclosures":[]}
        """
    }

    func send(_ request: URLRequest) async throws -> (Data, Int) {
        if isAway { throw URLError(.notConnectedToInternet) }
        let url = request.url!
        let sent = request.httpBody.flatMap {
            try? JSONSerialization.jsonObject(with: $0) as? [String: Any]
        }
        let one = Asked(
            method: request.httpMethod ?? "GET", path: url.path(), query: url.query() ?? "",
            headers: request.allHTTPHeaderFields ?? [:], body: sent ?? [:])
        asked.append(one)
        if let (body, status) = instead(one) { return (Data(body.utf8), status) }
        return answer(one, isFirst: url.query() == nil)
    }

    func lines(_ request: URLRequest, each: (String) -> Void) async throws {
        if isAway { throw URLError(.notConnectedToInternet) }
        for line in streamed {
            each(line)
            await Task.yield()
        }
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
                    highlights: Array(highlights.values), notes: Array(notes.values),
                    collections: Array(collections.values), collectionItems: Array(filed.values),
                    sources: Array(sources.values), entries: Array(entries.values), gone: gone,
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
        case ("PATCH", "items", _):
            if let isOn = asked.body["notForPublication"] as? Bool { items[id]?.notForPublication = isOn }
            if let isOn = asked.body["doNotProcess"] as? Bool { items[id]?.doNotProcess = isOn }
            return item(id)
        case ("PUT", "items", "progress"):
            if let offset = asked.body["offset"] as? Int { items[id]?.readingOffset = offset }
            if let at = asked.body["position"] as? Double { items[id]?.mediaPosition = at }
            if let page = asked.body["page"] as? Int { items[id]?.page = page }
            items[id]?.readingFraction = asked.body["fraction"] as? Double ?? 0
            return item(id)
        case ("PUT", "items", "place"):
            let src = asked.body["src"] as? String ?? ""
            items[id]?.mediaPlaces = [
                MediaPlace(src: src, at: asked.body["at"] as? Double ?? 0, setAt: 1)
            ]
            return item(id)
        case ("GET", "items", "layout"): return (Data(#"{"pages":[]}"#.utf8), 200)
        case ("GET", "items", "file"): return (Data("a PDF".utf8), 200)
        case ("POST", "items", "captures"):
            made += 1
            let image = asked.body["image"] as? [String: String]
            let highlight = Highlight(
                id: "api-\(made)", itemId: id,
                kind: HighlightKind(rawValue: asked.body["kind"] as? String ?? ""),
                quote: asked.body["alt"] as? String ?? "", prefix: "", suffix: "", position: nil,
                time: nil, rects: nil,
                capture: HighlightCapture(
                    source: asked.body["source"] as? String, mediaType: image?["mediaType"],
                    at: asked.body["at"] as? Double, description: nil, descriptionStatus: .pending),
                createdAt: 5, updatedAt: 5)
            highlights[highlight.id] = highlight
            return json(HighlightCreated(highlight: highlight, note: nil), 201)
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
        case ("GET", "entries", "content"):
            // `auto` is the page here: every source in these tests that asks for it is read so.
            let origin = asked.query == "origin=feed" ? "feed" : "page"
            return (Data(Self.text(id, origin).utf8), 200)
        case ("POST", "entries", "read") where parts.count == 2:
            if let ids = asked.body["ids"] as? [String] {
                for id in ids { entries[id]?.readAt = asked.body["read"] as? Bool == true ? 9 : nil }
                return (Data(#"{"marked":1}"#.utf8), 200)
            }
            let before = asked.body["before"] as? Double ?? 0
            for (id, entry) in entries where entry.createdAt <= before {
                entries[id]?.readAt = entry.readAt ?? 9
            }
            return (Data(#"{"marked":1}"#.utf8), 200)
        case ("POST", "entries", "read"):
            guard entries[id] != nil else { return (Data(), 404) }
            entries[id]?.readAt = asked.body["read"] as? Bool == true ? 9 : nil
            return json(entries[id]!)
        case ("POST", "entries", "save"):
            guard entries[id] != nil else { return (Data(#"{"error":"not found"}"#.utf8), 404) }
            entries[id]?.state = .saved
            entries[id]?.itemId = "saved-\(id)"
            save("saved-\(id)")
            return json(EntrySaved(entry: entries[id]!, itemId: "saved-\(id)"), 201)
        case ("GET", "collections", _) where parts.count == 1:
            let all = collections.values.map { one in
                ListedCollection(
                    id: one.id, name: one.name, notForPublication: one.notForPublication,
                    createdAt: one.createdAt, updatedAt: one.updatedAt, itemCount: items(in: one.id).count)
            }
            return json(CollectionList(collections: all, suggested: suggested))
        case ("POST", "collections", "collections"):
            made += 1
            collect("api-\(made)", asked.body["name"] as? String ?? "", created: 5)
            return json(collections["api-\(made)"]!, 201)
        case ("GET", "collections", _), ("PATCH", "collections", _), ("POST", "collections", _),
            ("DELETE", "collections", _):
            guard let one = collections[id] else { return (Data(#"{"error":"not found"}"#.utf8), 404) }
            switch asked.method {
            case "GET":
                return json(
                    CollectionDetail(collection: one, items: items(in: id).compactMap { self.items[$0] }))
            case "PATCH":
                let name = asked.body["name"] as? String
                if collections.values.contains(where: { $0.id != id && $0.name == name }) {
                    return (Data(#"{"error":"another Collection has that name"}"#.utf8), 409)
                }
                collections[id]?.name = name ?? one.name
                if let isOn = asked.body["notForPublication"] as? Bool {
                    collections[id]?.notForPublication = isOn
                }
                return json(collections[id]!)
            case "POST":
                let item = asked.body["itemId"] as? String ?? ""
                guard self.items[item] != nil else { return (Data(#"{"error":"not found"}"#.utf8), 404) }
                file(item, in: id, at: 5)
            default:
                if parts.count == 2 {
                    collections[id] = nil
                    filed = filed.filter { $0.value.collectionId != id }
                } else {
                    filed["\(id) \(parts[3])"] = nil
                }
            }
            return (Data(), 204)
        case ("GET", "connectors", _):
            let field = SourceField(
                name: "url", label: "Address", type: "url", required: true, placeholder: nil,
                help: nil)
            return json(
                ConnectorList(connectors: [
                    ConnectorInfo(
                        kind: "feed", label: "Feed", description: "", fields: [field],
                        accountFields: nil, finds: "feeds", makes: nil)
                ]))
        case ("POST", "sources", "sources"):
            subscribe("new")
            return json(sources["new"]!, 201)
        case ("PATCH", "sources", _):
            guard sources[id] != nil else { return (Data(), 404) }
            if let title = asked.body["title"] { sources[id]?.title = title as? String }
            if let folder = asked.body["folder"] { sources[id]?.folder = folder as? String }
            if let content = asked.body["content"] as? String {
                sources[id]?.content = SourceContent(rawValue: content)
            }
            return json(sources[id]!)
        case ("POST", "sources", "check"):
            sources[id]?.lastCheckedAt = 7
            publish("checked", in: id, at: 7)
            return (Data(), 202)
        case ("DELETE", "sources", _):
            sources[id] = nil
            entries = entries.filter { $0.value.sourceId != id }
            return (Data(), 204)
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

extension Permission {
    /// A member who said yes, in settings of the test's own.
    static func given() -> Permission {
        let permission = Permission(settings: UserDefaults(suiteName: "given.\(UUID())"))
        permission.give()
        return permission
    }
}
