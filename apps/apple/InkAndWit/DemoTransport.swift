#if DEBUG
    import Foundation

    /// The demo library: the app's tests and its pictures are drawn with what the web app's screens
    /// are drawn with (scripts/demo.ts). It is in the staging build alone, and only when asked for
    /// with `-demo YES`. Changes are kept in memory, so a test sees what it did.
    final class DemoTransport: Transport {
        private var answers: [String: Data]
        private let files: [String: String]
        private var made = 0
        /// What was put in a Collection since the library was last read, which the next reading names.
        private var filed: [CollectionItem] = []

        static func asked() -> DemoTransport? {
            UserDefaults.standard.bool(forKey: "demo") ? DemoTransport() : nil
        }

        /// The first page instead of the library: `-signup open`, `closed`, or `unknown` for no answer.
        static var signUp: String? { UserDefaults.standard.string(forKey: "signup") }

        init() {
            // The App Store's pictures show a library of made-up works (scripts/store-demo.ts).
            let name = UserDefaults.standard.bool(forKey: "store") ? "store" : "demo"
            guard let file = Bundle.main.url(forResource: name, withExtension: "json", subdirectory: "Demo"),
                let data = try? Data(contentsOf: file),
                let demo = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                let found = demo["answers"] as? [String: Any]
            else { fatalError("Run `pnpm --filter @library/apple build` first") }
            // The fixtures' clock stands still: their times are moved to now, so ages stay as drawn.
            let shift = Date.now.timeIntervalSince1970 * 1000 - (demo["now"] as? Double ?? 0)
            files = demo["files"] as? [String: String] ?? [:]
            answers = found.compactMapValues {
                try? JSONSerialization.data(withJSONObject: Self.moved($0, by: shift))
            }
            if UserDefaults.standard.bool(forKey: "new") { empty() }
            guard var media = held(ItemMedia.self, "/items/rec1/media") else { return }
            media.player?.src = Self.recording().absoluteString
            answers["/items/rec1/media"] = json(media)
        }

        /// A new member's library: `-new YES`.
        private func empty() {
            guard var page else { return }
            page.items = []
            page.texts = []
            page.highlights = []
            page.notes = []
            page.collections = []
            page.collectionItems = []
            page.sources = []
            page.entries = []
            answers["/sync"] = json(page)
            answers["/up-next"] = Data(#"{"entries":[]}"#.utf8)
            answers["/bulletin"] = json(CardList(cards: [], next: nil))
            guard var card = held(MembershipCard.self, "/membership/card") else { return }
            (card.items, card.highlights, card.pages) = (0, 0, 0)
            answers["/membership/card"] = json(card)
        }

        func send(_ request: URLRequest) async throws -> (Data, Int) {
            let url = request.url!
            let method = request.httpMethod ?? "GET"
            let parts = url.path().split(separator: "/").map(String.init)
            let body = request.httpBody.flatMap {
                try? JSONSerialization.jsonObject(with: $0) as? [String: Any]
            }
            // `-old YES`: an app too old for the API, once it has read its library.
            if UserDefaults.standard.bool(forKey: "old"), parts != ["me"],
                parts != ["sync"] || url.query() != nil
            {
                return (Data(), 426)
            }
            switch (method, parts.first, parts.last) {
            case ("GET", "auth", "ways"):
                if Self.signUp == "unknown" { return (Data(), 503) }
                let isOpen = Self.signUp != "closed"
                return (json(SignInOffer(google: false, password: false, signUp: isOpen)), 200)
            case ("PUT", "items", "shelf"): return move(parts[1], to: body?["shelf"] as? String)
            case ("PUT", "items", "progress"), ("PUT", "items", "place"), ("POST", "items", "opened"),
                ("POST", "items", "restore"):
                return one(parts[1])
            case ("PATCH", "items", _) where parts.count == 2: return hold(parts[1], body ?? [:])
            case ("PATCH", "links", _): return dismiss(link: parts[1])
            case ("POST", "items", "report"): return share(parts[1], body?["note"] as? String)
            case ("DELETE", "items", "report"):
                answers[url.path()] = json(ItemReportState(report: nil))
                return (json(ItemReportState(report: nil)), 200)
            case ("POST", "items", "highlights"): return highlight(parts[1], body ?? [:])
            case ("POST", "items", "captures"): return capture(parts[1], body ?? [:])
            case ("GET", "highlights", "media"):
                return pictures[parts[1]].map { ($0, 200) } ?? (Data(), 404)
            case ("POST", "items", "items"), ("POST", "uploads", _):
                return (Data(#"{"id":"made","type":"article","status":"queued","shelf":"reading"}"#.utf8), 202)
            case ("GET", "items", _) where parts.count == 2: return one(parts[1])
            case ("POST", "entries", "read"):
                let named = body?["ids"] as? [String]
                let ids = parts.count == 3 ? [parts[1]] : named ?? page?.entries.map(\.id) ?? []
                let read = (parts.count == 2 && named == nil) || body?["read"] as? Bool == true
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
            case ("POST", "links", "check"): return check(body?["urls"] as? [String] ?? [])
            case ("POST", "sources", "discover"):
                // A site without a feed, of which one can be made.
                let asked = (body?["settings"] as? [String: String])?.values.first ?? ""
                if asked.contains("no-feed") {
                    return (Data(#"{"sources":[],"problem":null}"#.utf8), 200)
                }
                return try read(parts, url)
            case ("POST", "sources", "make"): return try read(parts, url)
            case ("POST", "sources", "check"): return (Data(), 202)
            case ("POST", "sources", "sources"):
                return subscribe(body?["settings"] as? [String: String] ?? [:])
            case ("PATCH", "sources", _): return change(source: parts[1], body ?? [:])
            case ("POST", "cards", "act"), ("POST", "cards", "dismiss"):
                return act(on: parts[1], body?["action"] as? String)
            case ("POST", "activity", "undo"): return takeBack(parts[1])
            case ("POST", "invites", _): return invite(body?["email"] as? String ?? "")
            case ("DELETE", "invites", _): return withdraw(invite: parts[1])
            case ("POST", "cards", "seen"), ("POST", "pages", "opened"): return (Data(), 204)
            case ("POST", "chat", "chat"): return say(body?["body"] as? String ?? "")
            case ("POST", "chat", "page"): return savePage(of: parts[1])
            case ("POST", "pages", "comments"): return comment(on: parts[1], body ?? [:])
            case ("PATCH", "drafts", _): return edit(draft: parts[1], body ?? [:])
            case ("POST", "drafts", "drafts"): return (json(start(body ?? [:])), 201)
            case ("POST", "pitches", "draft"):
                return (json(start(["title": "Keep the log", "format": "linkedin"])), 201)
            case ("POST", "push", "apps"):
                let device = PushDevice(
                    id: "phone", name: "The app on iPhone", timeZone: "UTC", endpoint: "/demo",
                    createdAt: 1, lastPushAt: nil)
                answers["/push/devices"] = json(PushDeviceList(devices: [device]))
                return (json(device), 201)
            case ("DELETE", "push", _):
                answers["/push/devices"] = json(PushDeviceList(devices: []))
                return (Data(), 204)
            case ("POST", "push", "test"): return (json(PushTest(delivered: true, status: 200)), 200)
            case ("PATCH", "membership", _): return change(membership: body ?? [:])
            case ("DELETE", "drafts", _) where parts.count == 2:
                if var list = held(DraftList.self, "/drafts") {
                    list.drafts.removeAll { $0.id == parts[1] }
                    answers["/drafts"] = json(list)
                }
                return (Data(), 204)
            case ("POST", "collections", "items"):
                filed.append(
                    CollectionItem(
                        id: UUID().uuidString, collectionId: parts[1],
                        itemId: body?["itemId"] as? String ?? "",
                        createdAt: Date.now.timeIntervalSince1970 * 1000))
                return (Data(), 204)
            case ("POST", "collections", "collections"), ("PATCH", "collections", _),
                ("DELETE", "collections", _) where parts.count == 2:
                return change(collection: parts.count == 2 ? parts[1] : nil, method, body ?? [:])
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
            if path == "/search", let found = held(SearchResponse.self, path) {
                return (json(narrowed(found, url)), 200)
            }
            // Which version of an entry's text was asked for.
            if let query = url.query(), let data = answers["\(path)?\(query)"] { return (data, 200) }
            // The whole library the first time, and after that nothing changed elsewhere.
            if path == "/sync", url.query() != nil {
                let nothing = Data(Self.nothingNew.utf8)
                guard !filed.isEmpty, var news = try? JSONDecoder().decode(SyncPage.self, from: nothing)
                else { return (nothing, 200) }
                news.collectionItems = filed
                filed = []
                return (json(news), 200)
            }
            if let file = files[path].flatMap({ Data(base64Encoded: $0) }) { return (file, 200) }
            if let data = answers[path] ?? answers["/\(parts[0])/*/\(parts.last ?? "")"]
            {
                return (data, 200)
            }
            return (Data(#"{"error":"not found"}"#.utf8), 404)
        }

        /// Of what the demo finds for every word, the kind and the type that were asked for.
        private func narrowed(_ found: SearchResponse, _ url: URL) -> SearchResponse {
            let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            func asked(_ name: String) -> String? { query.first { $0.name == name }?.value }
            var found = found
            found.results.removeAll { result in
                if let kind = asked("kind"), result.kind.rawValue != kind { return true }
                guard let type = asked("type") else { return false }
                return items.first { $0.id == result.itemId }?.type.rawValue != type
            }
            return found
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
            #"{"items":[],"texts":[],"highlights":[],"notes":[],"collections":[],"collectionItems":[],"sources":[],"entries":[],"gone":[],"first":false,"last":false,"cursor":"demo","more":false}"#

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

        /// As the web's demo library: a feed by its address, and a front page that names one.
        private func check(_ links: [String]) -> (Data, Int) {
            let checks = links.map { link in
                let path = URL(string: link)?.path() ?? ""
                let isFeed = path.contains(/feed|rss|atom/)
                guard isFeed || ["", "/"].contains(path) else { return LinkCheck(url: link, source: nil) }
                return LinkCheck(
                    url: link,
                    source: LinkSource(
                        kind: "feed", label: "Feed",
                        title: isFeed ? "Field Notes on Software" : "Ink & Switch",
                        settings: ["address": link], isItself: isFeed))
            }
            return (json(LinkChecks(links: checks)), 200)
        }

        private func subscribe(_ settings: [String: String]) -> (Data, Int) {
            guard var page, var source = page.sources.first else { return (Data(), 404) }
            made += 1
            source.id = "made-\(made)"
            source.address = settings.values.first ?? ""
            source.title = nil
            source.feedTitle = nil
            source.folder = nil
            page.sources.append(source)
            answers["/sync"] = json(page)
            return (json(source), 201)
        }

        private func change(source id: String, _ change: [String: Any]) -> (Data, Int) {
            guard var page, let at = page.sources.firstIndex(where: { $0.id == id }) else {
                return (Data(), 404)
            }
            if let title = change["title"] {
                page.sources[at].title = title as? String ?? page.sources[at].feedTitle
            }
            if let folder = change["folder"] { page.sources[at].folder = folder as? String }
            if let content = change["content"] as? String {
                page.sources[at].content = SourceContent(rawValue: content)
            }
            answers["/sync"] = json(page)
            return (json(page.sources[at]), 200)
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

        private func hold(_ id: String, _ body: [String: Any]) -> (Data, Int) {
            guard let at = items.firstIndex(where: { $0.id == id }) else { return (Data(), 404) }
            if let isOn = body["notForPublication"] as? Bool { items[at].notForPublication = isOn }
            if let isOn = body["doNotProcess"] as? Bool { items[at].doNotProcess = isOn }
            return one(id)
        }

        private func dismiss(link id: String) -> (Data, Int) {
            for (path, _) in answers where path.hasSuffix("/links") {
                guard var list = held(LinkList.self, path) else { continue }
                list.links.removeAll { $0.id == id }
                answers[path] = json(list)
            }
            return (Data(), 204)
        }

        private func share(_ id: String, _ note: String?) -> (Data, Int) {
            let now = Date.now.timeIntervalSince1970 * 1000
            let state = ItemReportState(
                report: ItemReport(
                    id: "report", note: note ?? "", createdAt: now, until: now + 30 * 86_400_000,
                    openedAt: nil))
            answers["/items/\(id)/report"] = json(state)
            return (json(state), 200)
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

        /// What was captured, by the id it was given.
        private var pictures: [String: Data] = [:]

        private func capture(_ id: String, _ body: [String: Any]) -> (Data, Int) {
            made += 1
            let rect = (body["rect"] as? [String: Any])
                .flatMap { try? JSONSerialization.data(withJSONObject: $0) }
                .flatMap { try? JSONDecoder().decode(PageRect.self, from: $0) }
            let image = body["image"] as? [String: String]
            let highlight = Highlight(
                id: "made-\(made)", itemId: id,
                kind: HighlightKind(rawValue: body["kind"] as? String ?? ""),
                quote: body["alt"] as? String ?? "", prefix: "", suffix: "", position: nil,
                time: nil, rects: rect.map { [$0] },
                capture: HighlightCapture(
                    source: body["source"] as? String, mediaType: image?["mediaType"],
                    at: body["at"] as? Double, description: "A part of the page, kept in the demo.",
                    descriptionStatus: .done), createdAt: 0, updatedAt: 0)
            pictures[highlight.id] = image?["data"].flatMap { Data(base64Encoded: $0) }
            return (json(HighlightCreated(highlight: highlight, note: nil)), 201)
        }

        /// Ten minutes of silence, as a file the player can open.
        private static func recording() -> URL {
            let file = URL.temporaryDirectory.appending(path: "demo-recording.wav")
            let rate: UInt32 = 8_000
            let length = rate * 2 * 600
            func bytes(_ number: UInt32, _ count: Int) -> [UInt8] {
                (0..<count).map { UInt8(truncatingIfNeeded: number >> (8 * UInt32($0))) }
            }
            let head: [[UInt8]] = [
                Array("RIFF".utf8), bytes(36 + length, 4), Array("WAVEfmt ".utf8), bytes(16, 4),
                bytes(1, 2), bytes(1, 2), bytes(rate, 4), bytes(rate * 2, 4), bytes(2, 2),
                bytes(16, 2), Array("data".utf8), bytes(length, 4),
            ]
            var data = Data(head.joined())
            data.append(Data(count: Int(length)))
            try? data.write(to: file)
            return file
        }

        // MARK: The Writing desk and Membership

        private func start(_ body: [String: Any]) -> Draft {
            made += 1
            let now = Date.now.timeIntervalSince1970 * 1000
            let title = body["title"] as? String ?? ""
            let draft = Draft(
                id: "made-\(made)", pitchId: nil,
                format: PitchFormat(rawValue: body["format"] as? String ?? ""), topic: title,
                title: title, body: body["body"] as? String ?? "", citations: [], publishedAt: nil,
                publishedUrl: nil, createdAt: now, updatedAt: now)
            let others = held(DraftList.self, "/drafts")?.drafts ?? []
            answers["/drafts"] = json(DraftList(drafts: [draft] + others))
            return draft
        }

        private func edit(draft id: String, _ body: [String: Any]) -> (Data, Int) {
            guard var list = held(DraftList.self, "/drafts"),
                let at = list.drafts.firstIndex(where: { $0.id == id })
            else { return (Data(), 404) }
            list.drafts[at].title = body["title"] as? String ?? list.drafts[at].title
            list.drafts[at].body = body["body"] as? String ?? list.drafts[at].body
            list.drafts[at].updatedAt += 1
            answers["/drafts"] = json(list)
            return (json(list.drafts[at]), 200)
        }

        /// Makes one, renames it, keeps it from publication or removes it, as the list shows it.
        private func change(collection id: String?, _ method: String, _ body: [String: Any])
            -> (Data, Int)
        {
            guard var list = held(CollectionList.self, "/collections") else { return (Data(), 404) }
            if method == "DELETE" {
                list.collections.removeAll { $0.id == id }
                answers["/collections"] = json(list)
                return (Data(), 204)
            }
            let old = list.collections.first { $0.id == id }
            if id != nil, old == nil { return (Data(), 404) }
            made += 1
            var one =
                old
                ?? ListedCollection(
                    id: "made-\(made)", name: "", notForPublication: false,
                    createdAt: Date.now.timeIntervalSince1970 * 1000, updatedAt: 1, itemCount: 0)
            one.name = body["name"] as? String ?? one.name
            one.notForPublication = body["notForPublication"] as? Bool ?? one.notForPublication
            list.collections.removeAll { $0.id == one.id }
            list.collections.append(one)
            answers["/collections"] = json(list)
            return (
                json(
                    LibraryCollection(
                        id: one.id, name: one.name, notForPublication: one.notForPublication,
                        createdAt: one.createdAt, updatedAt: one.updatedAt)), 200)
        }

        private func change(membership body: [String: Any]) -> (Data, Int) {
            guard let data = answers["/membership"],
                var now = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                var settings = now["settings"] as? [String: Any]
            else { return (Data(), 404) }
            for (name, value) in body["settings"] as? [String: Any] ?? [:] where name != "publicist" {
                settings[name] = value
            }
            now["settings"] = settings
            now["notes"] = body["notes"] ?? now["notes"]
            let found = (try? JSONSerialization.data(withJSONObject: now)) ?? data
            answers["/membership"] = found
            return (found, 200)
        }

        // MARK: The Librarian

        private func act(on id: String, _ action: String?) -> (Data, Int) {
            guard var board = held(CardList.self, "/bulletin"),
                let at = board.cards.firstIndex(where: { $0.id == id })
            else { return (Data(), 404) }
            board.cards[at].state = action == nil ? .dismissed : .acted
            board.cards[at].actedWith = action
            answers["/bulletin"] = json(board)
            let card = board.cards[at]
            if action == nil { return (json(card), 200) }
            return (json(CardActed(card: card, itemId: nil, sourceId: nil)), 200)
        }

        private func say(_ words: String) -> (Data, Int) {
            guard var chat = held(ChatHistory.self, "/chat") else { return (Data(), 404) }
            made += 1
            let now = Date.now.timeIntervalSince1970 * 1000
            let message = ChatMessage(
                id: "said-\(made)", author: .owner, authorName: nil, body: words, outside: nil,
                citations: [], steps: [], status: .done, replyTo: nil, subject: nil, cards: [],
                pageId: nil, createdAt: now)
            var answer = message
            answer.id = "answer-\(made)"
            answer.author = .librarian
            answer.body = ""
            answer.status = .answering
            answer.replyTo = message.id
            answer.createdAt = now + 1
            chat.messages += [message, answer]
            answers["/chat"] = json(chat)
            return (json(ChatSent(message: message, answer: answer)), 202)
        }

        /// An answer comes a few words at a time, as the Librarian's does.
        func lines(_ request: URLRequest, each: (String) -> Void) async throws {
            let id = request.url!.pathComponents.dropLast().last ?? ""
            guard var chat = held(ChatHistory.self, "/chat"),
                let at = chat.messages.firstIndex(where: { $0.id == id })
            else { throw Failure.unanswered(404) }
            for part in ["", "You saved **two pieces** on this. ", "Both say to keep a log. [item:a1]"] {
                chat.messages[at].steps = ["Searched the library"]
                chat.messages[at].body += part
                each("data: " + String(decoding: json(chat.messages[at]), as: UTF8.self))
                try await Task.sleep(for: .milliseconds(700))
            }
            chat.messages[at].status = .done
            chat.messages[at].citations = [
                Citation(
                    type: "item", id: "a1", itemId: "a1", title: items.first { $0.id == "a1" }?.title,
                    quote: nil)
            ]
            answers["/chat"] = json(chat)
            each("data: " + String(decoding: json(chat.messages[at]), as: UTF8.self))
        }

        private func savePage(of id: String) -> (Data, Int) {
            guard var chat = held(ChatHistory.self, "/chat"),
                let at = chat.messages.firstIndex(where: { $0.id == id })
            else { return (Data(), 404) }
            chat.messages[at].pageId = "pg7"
            answers["/chat"] = json(chat)
            return (json(ChatSaved(pageId: "pg7", message: chat.messages[at])), 201)
        }

        private func comment(on id: String, _ body: [String: Any]) -> (Data, Int) {
            guard var page = held(Page.self, "/pages/\(id)") else { return (Data(), 404) }
            made += 1
            let now = Date.now.timeIntervalSince1970 * 1000
            let comment = PageComment(
                id: "comment-\(made)", pageId: id,
                kind: CommentKind(rawValue: body["kind"] as? String ?? ""), mark: nil,
                quote: (body["passage"] as? [String: String])?["quote"], anchored: true, start: nil,
                end: nil, author: "owner", origin: nil, state: .open,
                messages: [
                    CommentMessage(
                        id: "message-\(made)", author: "owner", body: body["body"] as? String ?? "",
                        revision: nil, createdAt: now)
                ],
                moves: [], createdAt: now, updatedAt: now)
            page.comments.insert(comment, at: 0)
            answers["/pages/\(id)"] = json(page)
            return (json(comment), 201)
        }

        private func invite(_ email: String) -> (Data, Int) {
            guard var mine = held(MyInvites.self, "/invites") else { return (Data(), 404) }
            let now = milliseconds()
            mine.left -= 1
            mine.invites.insert(
                MyInvite(
                    id: "mi\(mine.invites.count + 1)", email: email, createdAt: now,
                    expiresAt: now + 14 * 86_400_000, state: .open), at: 0)
            answers["/invites"] = json(mine)
            return (json(mine), 201)
        }

        private func withdraw(invite id: String) -> (Data, Int) {
            guard var mine = held(MyInvites.self, "/invites"),
                let at = mine.invites.firstIndex(where: { $0.id == id })
            else { return (Data(), 404) }
            mine.left += 1
            mine.invites[at].state = .withdrawn
            answers["/invites"] = json(mine)
            return (json(mine), 200)
        }

        private func takeBack(_ id: String) -> (Data, Int) {
            guard var log = held(ActivityList.self, "/activity"),
                let at = log.activities.firstIndex(where: { $0.id == id })
            else { return (Data(), 404) }
            log.activities[at].undoneAt = milliseconds()
            answers["/activity"] = json(log)
            return (json(log.activities[at]), 200)
        }

        private func held<Thing: Decodable>(_ type: Thing.Type, _ path: String) -> Thing? {
            answers[path].flatMap { try? JSONDecoder().decode(type, from: $0) }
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

    /// Lets the app notify, and never does.
    final class DemoPhone: Phone {
        func isAllowed() async -> Bool { true }
        func ask() async throws -> Bool { true }
        func token() async throws -> String { "demo" }
        func stop() {}
        func show(badge: Int) {}

        /// Empty each time the demo library is opened.
        static func settings() -> UserDefaults {
            let name = "demo"
            UserDefaults.standard.removePersistentDomain(forName: name)
            return UserDefaults(suiteName: name) ?? .standard
        }
    }
#endif
