import Foundation
import Testing

@testable import InkAndWit

/// Finding things on the phone: the kept texts without a connection (decision 1411), the iPhone's
/// own search (1413), and what either costs a large library (1412).
struct FindTests {
    private func text(_ id: String, _ blocks: String) -> String {
        #"{"itemId":"\#(id)","blocks":[\#(blocks)]}"#
    }

    private func settles(_ isSo: () async -> Bool) async throws {
        for _ in 0..<300 {
            if await isSo() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(await isSo())
    }

    // MARK: The texts

    @Test func findsATextByAWordThatIsOnlyInIt() async throws {
        let server = Server()
        server.save("a", title: "On reading")
        server.save("b", title: "Another")
        let long = String(repeating: "Something else entirely. ", count: 40)
        let body = text(
            "a",
            """
            {"type":"paragraph","content":[{"text":"\(long)"}]},
            {"type":"list","items":[[{"type":"paragraph","content":[{"text":"The old "},\
            {"text":"Lighthouse"},{"text":" at Pointe-Noire"}]}]]},
            {"type":"image","src":"x","alt":"","description":"A zebra by a river"}
            """)
        server.instead = { $0.path == "/items/a/content" ? (body, 200) : nil }
        let library = server.library()
        await library.refresh()
        try await settles { await library.find("lighthouse").map(\.itemId) == ["a"] }
        server.isAway = true
        let found = try #require(await library.find("LIGHTHOUSE pointe").first)
        #expect(found.kind == .item)
        #expect(found.title == "On reading")
        #expect(found.snippet.contains("The old Lighthouse at Pointe-Noire"))
        #expect(found.snippet.count < 400, "the passage and not the text")
        #expect(await library.find("lightho").count == 1, "a word half typed")
        #expect(await library.find("zebra").count == 1, "what a picture shows")
        #expect(await library.find("lighthouse submarine").isEmpty)
        #expect(await library.find("short").count == 2, "the summary of each")
        #expect(await library.find("\"( *").isEmpty)
        // By its title it is there once, without a passage.
        #expect(await library.find("reading").map(\.snippet) == [""])
    }

    @Test func aTextThatLeavesThePhoneLeavesTheIndex() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        let server = Server()
        server.save("a")
        server.save("b")
        let body = text("x", #"{"type":"paragraph","content":[{"text":"Lighthouse"}]}"#)
        server.instead = { $0.path.hasSuffix("/content") ? (body, 200) : nil }
        let library = server.library(Kept.open(folder.appending(path: "library.sqlite")))
        await library.refresh()
        try await settles { await library.find("lighthouse").count == 2 }
        // Deleted for good elsewhere, which the whole library says by not naming it.
        try library.make(.delete(item: "b"))
        #expect(await library.find("lighthouse").map(\.itemId) == ["a"])
        server.items["b"] = nil

        let index = Texts(file: folder.appending(path: "texts.sqlite"))
        #expect(await index.search("lighthouse", limit: 9).count == 2, "it is in a file")
        #expect(await index.missing(["a": library.kept.textMarks()["a"]!], turn: 0).isEmpty)
        #expect(await index.search("lighthouse", limit: 9).map(\.item) == ["a"])

        library.leave(withChanges: true)
        try await settles { await library.texts.search("lighthouse", limit: 9).isEmpty }
        let after = Texts(file: folder.appending(path: "texts.sqlite"))
        #expect(await after.search("lighthouse", limit: 9).isEmpty)
    }

    @Test func aTextWhoseDetailsCameIsFoundMeanwhile() async {
        let index = Texts(file: nil)
        let body = Data(text("a", #"{"type":"paragraph","content":[{"text":"Lighthouse"}]}"#).utf8)
        await index.keep("a", mark: "1", json: body, enrichment: Data(), turn: 0)
        #expect(await index.missing(["a": "2"], turn: 0) == ["a"])
        #expect(await index.search("lighthouse", limit: 9).count == 1)
        await index.keep("a", mark: "2", json: body, enrichment: Data(), turn: 0)
        #expect(await index.search("lighthouse", limit: 9).count == 1)
    }

    @Test func aDamagedIndexIsMadeAgainFromTheLibrary() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data(repeating: 7, count: 9000).write(to: folder.appending(path: "texts.sqlite"))
        let server = Server()
        server.save("a")
        let library = server.library(Kept.open(folder.appending(path: "library.sqlite")))
        await library.refresh()
        try await settles { await library.find("short").count == 1 }
    }

    // MARK: The iPhone's own search

    private actor Told: PhoneIndex {
        private(set) var things: [String: Findable] = [:]
        private(set) var added = 0
        private(set) var cleared = 0
        private var isBroken = false
        func breaks(_ isBroken: Bool) { self.isBroken = isBroken }
        func add(_ things: [Findable]) -> Bool {
            guard !isBroken else { return false }
            added += things.count
            for thing in things { self.things[thing.id] = thing }
            return true
        }
        func remove(_ ids: [String]) -> Bool {
            for id in ids { things[id] = nil }
            return !isBroken
        }
        func clear() -> Bool {
            cleared += 1
            things = [:]
            return !isBroken
        }
    }

    private func page(_ id: String, _ title: String, at updated: Double = 1) -> PageSummary {
        PageSummary(
            id: id, kind: "topic", title: title, summary: "About \(title)", status: .active,
            itemId: nil, topicId: nil, revision: 1, unreadOnly: false, updatedAt: updated)
    }

    @Test func theSearchIsToldOfWhatChangedAndOfNothingElse() async throws {
        let server = Server()
        server.save("a")
        server.save("b")
        let library = server.library()
        await library.sync()
        let told = Told()
        let search = PhoneSearch(told)
        search.tell(library.kept)
        await search.running?.value
        #expect(await told.things.keys.sorted() == ["a", "b"])
        #expect(await told.cleared == 1, "what an earlier version left there goes first")
        #expect(await told.added == 2)
        // The stand-in for the API names all it has each time it is asked what changed.
        server.isAway = true

        try library.make(
            .highlight(
                id: "h", item: "a",
                selection: Selection(
                    quote: "a lighthouse", prefix: "", suffix: "",
                    position: Position(start: 1, end: 2))))
        try library.kept.keep(text: Data("{}".utf8), of: "a", version: 1)
        try library.kept.keep(
            ItemEnrichment(
                itemId: "a", summary: "Of towers", keyPoints: [], whyItMatters: nil,
                tags: [ItemTag(id: "t", name: "coast")],
                topics: [Topic(id: "o", name: "Navigation", description: "")]), of: "a")
        try library.make(.delete(item: "b"))
        search.tell(library.kept)
        await search.running?.value
        #expect(await told.things.keys.sorted() == ["a"])
        #expect(await told.added == 3)
        let a = try #require(await told.things["a"])
        #expect(a.text == "a lighthouse")
        #expect(a.about.hasSuffix("\nOf towers"))
        #expect(a.words == ["Navigation", "coast"])

        // What the phone did not take is told again.
        await told.breaks(true)
        try library.make(.restore(item: "b"))
        search.tell(library.kept)
        await search.running?.value
        #expect(await told.added == 3)
        await told.breaks(false)
        search.tell(library.kept)
        await search.running?.value
        #expect(await told.things.keys.sorted() == ["a", "b"])
        #expect(await told.cleared == 1)
    }

    @Test func thePagesOfTheEncyclopediaAreFoundByTheirNames() async throws {
        let library = Server().library()
        let kept = library.kept
        try kept.keep([page("1", "Attention"), page("2", "Old name")], as: "pages")
        let told = Told()
        let search = PhoneSearch(told)
        search.tell(kept)
        await search.running?.value
        #expect(await told.things.values.map(\.title).sorted() == ["Attention", "Old name"])
        for id in await told.things.keys { #expect(Findable.place(of: id) != .item(id)) }
        #expect(Findable.place(of: "a") == .item("a"))
        search.tell(kept)
        await search.running?.value
        #expect(await told.added == 2, "they were told already")
        try await Task.sleep(for: .milliseconds(5))
        try kept.keep([page("2", "New name", at: 2)], as: "pages")
        search.tell(kept)
        await search.running?.value
        #expect(await told.things.values.map(\.title) == ["New name"])
        #expect(await told.added == 3)

        try kept.clear()
        search.clear()
        search.tell(kept)
        await search.running?.value
        #expect(await told.things.isEmpty)
    }

    // MARK: A large library

    /// The longest of a few goes would say what the machine was busy with, and the shortest says
    /// what it costs.
    private func cost(_ work: () -> Void) -> Duration {
        (0..<3).map { _ in ContinuousClock().measure(work) }.min()!
    }

    @Test func aLargeLibraryCostsTheScreenLittle() async throws {
        let server = Server()
        for number in 0..<80 { server.subscribe("s\(number)", folder: "f\(number % 8)") }
        for number in 0..<20_000 {
            server.save("i\(number)", created: Double(number))
            server.publish("e\(number)", in: "s\(number % 80)", at: Double(number))
            if number % 400 == 0 { server.entries["e\(number)"]?.state = .saved }
        }
        let kept = Kept.inMemory()
        try kept.take(
            SyncPage(
                items: Array(server.items.values), texts: [], highlights: [], notes: [], collections: [], collectionItems: [],
                sources: Array(server.sources.values), entries: Array(server.entries.values),
                gone: [], first: true, last: true, cursor: "log.1", more: false))

        let most = Duration.milliseconds(50)
        let model = PeriodicalsModel()
        #expect(cost { model.show(.all, .unread, kept) } < most)
        #expect(model.entries.first?.id == "e19999")
        #expect(model.unread(in: .all) == 20_000)
        #expect(cost { model.show(.folder("f1"), .unread, kept) } < most)
        #expect(cost { model.show(.all, .saved, kept) } < most)
        #expect(model.entries.count == 50)

        // A list held to one kind, also one the library holds nothing of, reads no more than it shows.
        #expect(cost { _ = kept.items(.reading, limit: 51) } < most)
        #expect(cost { _ = kept.items(.reading, type: .video, oldestFirst: true, limit: 51) } < most)
        #expect(cost { _ = kept.items(type: .video, limit: 51) } < most)

        // Leaving the app: all of it is still to be told, and no step of it holds the screen long.
        try kept.tellAll()
        #expect(cost { _ = kept.untold(limit: PhoneSearch.batch) } < most)
        let told = Told()
        let search = PhoneSearch(told)
        search.tell(kept)
        #expect(kept.untold(limit: 1).items.count == 1, "asking for it returns at once")
        await search.running?.value
        #expect(await told.things.count == 20_000)
        #expect(cost { search.tell(kept) } < most)
    }
}
