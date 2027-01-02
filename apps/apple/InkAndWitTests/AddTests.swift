import Foundation
import Testing

@testable import InkAndWit

struct AddTests {
    private static let feed = "https://notes.example/feed.xml"
    private static let site = "https://studio.example/"
    private static let repo = "https://github.com/acme/tool"
    private static let page = "https://example.com/a"

    /// A library that knows the feed and the site above, and files a repository in Reference.
    private func filled() -> Server {
        let server = Server()
        server.subscribe("made")
        let made = String(decoding: try! JSONEncoder().encode(server.sources["made"]!), as: UTF8.self)
        server.instead = { asked in
            switch (asked.method, asked.path) {
            case ("POST", "/links/check"):
                let links = (asked.body["urls"] as? [String] ?? []).map { link in
                    guard [Self.feed, Self.site].contains(link) else {
                        return #"{"url":"\#(link)","source":null}"#
                    }
                    return """
                        {"url":"\(link)","source":{"kind":"feed","label":"Feed","title":"Notes",\
                        "settings":{"address":"\(Self.feed)"},"self":\(link == Self.feed)}}
                        """
                }
                return (#"{"links":[\#(links.joined(separator: ","))]}"#, 200)
            case ("POST", "/items"):
                let isRepo = asked.body["url"] as? String == Self.repo
                return (
                    """
                    {"id":"new","type":"\(isRepo ? "repo" : "article")","status":"queued",\
                    "shelf":"\(isRepo ? "reference" : "reading")"}
                    """, 202
                )
            case ("POST", "/sources"): return (made, 201)
            case ("PUT", "/items/new/shelf"): return ("{}", 200)
            default: return nil
            }
        }
        return server
    }

    private func sent(_ server: Server, _ path: String) -> [Server.Asked] {
        server.changes.filter { $0.path == path }
    }

    @Test func findsEveryLinkOnce() {
        #expect(
            links(in: "See https://example.com/a, node.js and\nhttps://example.com/b. https://example.com/a")
                == ["https://example.com/a", "https://example.com/b"])
        #expect(links(in: "example.org/trees") == ["https://example.org/trees"])
        #expect(links(in: "trees").isEmpty)
    }

    @Test func offersWhatTheWebOffers() async {
        let server = filled()
        let model = AddModel()
        model.text = [Self.feed, Self.site, Self.repo, Self.page].joined(separator: " ")
        #expect(model.choice(for: Self.repo) == .reference, "known from the address alone")
        #expect(!model.isChecked(Self.feed))
        await model.check(with: server.library().api, after: .zero)
        #expect(model.links.map(model.choice) == [.subscribe, .subscribe, .reference, .reading])
        #expect(model.choices(for: Self.page) == [.reading, .reference])
        #expect(model.choices(for: Self.site).first == .subscribe)
        await model.check(with: server.library().api, after: .zero)
        #expect(sent(server, "/links/check").count == 1, "asked once")
    }

    @Test func savesEachAsItStandsWithOnePress() async {
        let server = filled()
        let model = AddModel()
        model.text = [Self.feed, Self.repo, Self.page].joined(separator: "\n")
        model.pick(.reference, for: Self.page)
        // Saved before the check had its time: it is asked now.
        let words = await model.save(with: server.library()) { _, _ in false }
        #expect(words == "Saved 2 items to Reference. Subscribed to “Source made”.")
        #expect(sent(server, "/items").map { $0.body["url"] as? String } == [Self.repo, Self.page])
        #expect(sent(server, "/items/new/shelf").count == 1, "only the member's own pick moves one")
        #expect(sent(server, "/sources").count == 1)
    }

    @Test func aFeedCanStillBeSavedAsAPage() async {
        let server = filled()
        let model = AddModel()
        model.text = Self.feed
        await model.check(with: server.library().api, after: .zero)
        model.pick(.reading, for: Self.feed)
        #expect(await model.save(with: server.library()) { _, _ in false } == "Saved to Reading.")
        #expect(sent(server, "/sources").isEmpty)
    }

    @Test func offlineTheLinksWaitWithTheirShelf() async {
        let server = filled()
        server.isAway = true
        let model = AddModel()
        model.text = [Self.feed, Self.page].joined(separator: " ")
        model.pick(.reference, for: Self.page)
        var kept: [String: Shelf?] = [:]
        let words = await model.save(with: server.library()) {
            kept[$0] = $1
            return true
        }
        #expect(words == "2 links are kept on this \(ThisDevice.name). They are saved when you are online.")
        #expect(kept == [Self.feed: nil, Self.page: .reference])
    }

    @Test func whatWasNotSavedStaysWithItsReason() async {
        let server = filled()
        let answer = server.instead
        server.instead = { asked in
            asked.path == "/items" && asked.body["url"] as? String == Self.page
                ? (#"{"error":"That is enough for today."}"#, 403) : answer(asked)
        }
        let model = AddModel()
        model.text = [Self.repo, Self.page].joined(separator: " ")
        #expect(await model.save(with: server.library()) { _, _ in false } == nil)
        #expect(model.links == [Self.page])
        #expect(
            model.error
                == "Saved to Reference. 1 could not be saved. example.com/a: That is enough for today.")
        model.text = "trees"
        #expect(model.error == nil)
        #expect(await model.save(with: server.library()) { _, _ in false } == nil)
        #expect(model.error == "That is not a web address.")
    }

    @Test func sendsSeveralFilesAndKeepsThemOffline() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let files = ["One.pdf", "Two.epub", "Three.docx"].map { folder.appending(path: $0) }
        for file in files { try Data("file".utf8).write(to: file) }
        let server = filled()
        let answer = server.instead
        server.instead = { asked in
            asked.path == "/uploads"
                ? (#"{"id":"new","type":"pdf","status":"queued","shelf":"reading"}"#, 202) : answer(asked)
        }
        let model = AddModel()
        #expect(await model.send(Array(files.prefix(2)), with: server.library()) { _ in false } == "Saved 2 items.")
        #expect(sent(server, "/uploads").count == 2)
        #expect(await model.send(files, with: server.library()) { _ in false } == nil)
        #expect(
            model.error
                == "Saved 2 items. 1 could not be saved. “Three.docx”: Only PDF, EPUB, Markdown and text files can be saved.")

        server.isAway = true
        let settings = UserDefaults(suiteName: UUID().uuidString)!
        let waiting = Waiting(folder: folder.appending(path: "Waiting"), settings: settings)
        waiting.member = "ada"
        let words = await model.send(Array(files.prefix(2)), with: server.library()) { waiting.keep(file: $0) }
        #expect(words == "2 files are kept on this \(ThisDevice.name). They are saved when you are online.")
        for file in files { try FileManager.default.removeItem(at: file) }
        #expect(waiting.keep("https://example.com/a", html: nil, shelf: .reference))
        #expect(await waiting.save(with: server.library().api, for: "ada").saved == 0, "still offline")
        #expect(waiting.count(for: "ada") == 3)
        server.isAway = false
        let sent = await waiting.save(with: server.library().api, for: "ada")
        #expect(sent.words == "Saved a link and 2 files you shared offline.")
        #expect(self.sent(server, "/uploads").last?.query == "name=Two.epub")
        #expect(self.sent(server, "/items/new/shelf").count == 1)
        #expect(try FileManager.default.contentsOfDirectory(atPath: folder.appending(path: "Waiting").path()).isEmpty)
    }

    @Test func whatIsTooLargeOrTooMuchDoesNotWait() throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let waiting = Waiting(
            folder: folder.appending(path: "Waiting"), settings: UserDefaults(suiteName: UUID().uuidString)!)
        let file = folder.appending(path: "Book.pdf")
        try Data("file".utf8).write(to: file)
        #expect(!waiting.keep(file: file), "nobody is signed in")
        waiting.member = "ada"
        let handle = try FileHandle(forWritingTo: file)
        try handle.truncate(atOffset: UInt64(API.maxUpload))
        for _ in 0..<(Waiting.roomForFiles / API.maxUpload) { #expect(waiting.keep(file: file)) }
        #expect(!waiting.keep(file: file), "no room for another")
        waiting.clear(for: "ada")
        #expect(waiting.keep(file: file))
        try handle.truncate(atOffset: UInt64(API.maxUpload + 1))
        try handle.close()
        #expect(!waiting.keep(file: file))
        try FileManager.default.removeItem(at: folder)
    }
}
