#if DEBUG
    import Foundation

    /// The demo library: the app's tests and its pictures are drawn with what the web app's screens
    /// are drawn with (scripts/demo.ts). It is in the staging build alone, and only when asked for
    /// with `-demo YES`. Changes are kept in memory, so a test sees what it did.
    final class DemoTransport: Transport {
        private var answers: [String: Data]
        private var made = 0

        static func asked() -> DemoTransport? {
            UserDefaults.standard.bool(forKey: "demo") ? DemoTransport() : nil
        }

        init() {
            guard let file = Bundle.main.url(forResource: "demo", withExtension: "json", subdirectory: "Demo"),
                let data = try? Data(contentsOf: file),
                let demo = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                let found = demo["answers"] as? [String: Any]
            else { fatalError("Run `pnpm --filter @library/apple build` first") }
            // The fixtures' clock stands still: their times are moved to now, so ages stay as drawn.
            let shift = Date.now.timeIntervalSince1970 * 1000 - (demo["now"] as? Double ?? 0)
            answers = found.compactMapValues {
                try? JSONSerialization.data(withJSONObject: Self.moved($0, by: shift))
            }
        }

        func send(_ request: URLRequest) async throws -> (Data, Int) {
            let url = request.url!
            let method = request.httpMethod ?? "GET"
            let parts = url.path().split(separator: "/").map(String.init)
            let body = request.httpBody.flatMap {
                try? JSONSerialization.jsonObject(with: $0) as? [String: Any]
            }
            switch (method, parts.first, parts.last) {
            case ("PUT", "items", "shelf"): return move(parts[1], to: body?["shelf"] as? String)
            case ("PUT", "items", "progress"), ("POST", "items", "opened"),
                ("POST", "items", "restore"):
                return one(parts[1])
            case ("POST", "items", "highlights"): return highlight(parts[1], body ?? [:])
            case ("POST", "items", "items"), ("POST", "uploads", _):
                return (Data(#"{"id":"made","type":"article","status":"queued","shelf":"reading"}"#.utf8), 202)
            case ("GET", "items", _) where parts.count == 2: return one(parts[1])
            case ("POST", "entries", "read"):
                let ids = parts.count == 3 ? [parts[1]] : page?.entries.map(\.id) ?? []
                let read = parts.count == 2 || body?["read"] as? Bool == true
                return change(ids) { $0.readAt = read ? $0.createdAt : nil }
            case ("POST", "entries", "save"):
                let item = items.first?.id
                let (data, status) = change([parts[1]]) {
                    $0.state = .saved
                    $0.itemId = item
                }
                guard let entry = try? JSONDecoder().decode(Entry.self, from: data) else {
                    return (data, status)
                }
                return (json(EntrySaved(entry: entry, itemId: item ?? "")), 201)
            case ("POST", "sources", "discover"): return try read(parts, url)
            case ("DELETE", _, _): return (Data(), 204)
            case ("GET", _, _): return try read(parts, url)
            default: return (Data(#"{"error":"The demo library cannot do that."}"#.utf8), 400)
            }
        }

        private func read(_ parts: [String], _ url: URL) throws -> (Data, Int) {
            let path = "/" + parts.joined(separator: "/")
            // `-away YES` asks the search of the phone itself.
            if path == "/search", UserDefaults.standard.bool(forKey: "away") {
                throw URLError(.notConnectedToInternet)
            }
            // Which version of an entry's text was asked for.
            if let query = url.query(), let data = answers["\(path)?\(query)"] { return (data, 200) }
            // The whole library the first time, and after that nothing changed elsewhere.
            if path == "/sync", url.query() != nil { return (Data(Self.nothingNew.utf8), 200) }
            if let data = answers[path] ?? answers["/\(parts[0])/*/\(parts.last ?? "")"]
            {
                return (data, 200)
            }
            return (Data(#"{"error":"not found"}"#.utf8), 404)
        }

        private var items: [Item] {
            get { page?.items ?? [] }
            set {
                guard var page else { return }
                page.items = newValue
                answers["/sync"] = json(page)
            }
        }

        private var page: SyncPage? {
            answers["/sync"].flatMap { try? JSONDecoder().decode(SyncPage.self, from: $0) }
        }

        private static let nothingNew =
            #"{"items":[],"texts":[],"highlights":[],"notes":[],"sources":[],"entries":[],"gone":[],"first":false,"last":false,"cursor":"demo","more":false}"#

        private func change(_ ids: [String], _ how: (inout Entry) -> Void) -> (Data, Int) {
            guard var page else { return (Data(), 404) }
            for at in page.entries.indices where ids.contains(page.entries[at].id) {
                how(&page.entries[at])
            }
            answers["/sync"] = json(page)
            guard let entry = page.entries.first(where: { $0.id == ids.first }) else {
                return (Data(), 404)
            }
            return (json(entry), 200)
        }

        private func one(_ id: String) -> (Data, Int) {
            guard let item = items.first(where: { $0.id == id }) else { return (Data(), 404) }
            return (json(item), 200)
        }

        private func move(_ id: String, to shelf: String?) -> (Data, Int) {
            guard let shelf, let at = items.firstIndex(where: { $0.id == id }) else { return (Data(), 404) }
            items[at].shelf = Shelf(rawValue: shelf)
            return one(id)
        }

        private func highlight(_ id: String, _ body: [String: Any]) -> (Data, Int) {
            made += 1
            let place = (body["position"] as? [String: Int]) ?? [:]
            let highlight = Highlight(
                id: "made-\(made)", itemId: id, kind: .text, quote: body["quote"] as? String ?? "",
                prefix: "", suffix: "",
                position: Position(start: place["start"] ?? 0, end: place["end"] ?? 0),
                time: nil, rects: nil, capture: nil, createdAt: 0, updatedAt: 0)
            return (json(HighlightCreated(highlight: highlight, note: nil)), 201)
        }

        private func json(_ value: some Encodable) -> Data { (try? JSONEncoder().encode(value)) ?? Data() }

        private static func moved(_ value: Any, by shift: Double) -> Any {
            if let list = value as? [Any] { return list.map { moved($0, by: shift) } }
            guard let object = value as? [String: Any] else { return value }
            return object.reduce(into: [String: Any]()) { result, field in
                if field.key.hasSuffix("At"), let time = field.value as? Double {
                    result[field.key] = (time + shift).rounded()
                } else {
                    result[field.key] = moved(field.value, by: shift)
                }
            }
        }
    }
#endif
