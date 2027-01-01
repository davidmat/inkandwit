import Foundation
import Testing

@testable import InkAndWit

struct PeriodicalsTests {
    /// Two sources in a folder and one beside them, with an entry each and one more.
    private func filled() -> Server {
        let server = Server()
        server.subscribe("a", folder: "Science")
        server.subscribe("b", folder: "Science")
        server.subscribe("c")
        server.publish("a1", in: "a", at: 1)
        server.publish("a2", in: "a", at: 4)
        server.publish("b1", in: "b", at: 2)
        server.publish("c1", in: "c", at: 3)
        return server
    }

    private func ids(_ library: Library, _ scope: Kept.Scope, unread: Bool = false) -> [String] {
        library.kept.entries(scope, unread: unread, limit: 9).map(\.id)
    }

    private func readAhead(_ library: Library, _ id: String) async throws {
        for _ in 0..<100 where library.kept.text(id, .feed) == nil {
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    // MARK: Lists

    @Test func anEntryKnowsTheOnesBesideItAlsoOnceTheyAreRead() async throws {
        let library = filled().library()
        await library.sync()
        let model = PeriodicalsModel()
        model.read(library.kept)
        var order = Order()
        order.take(model.texts)
        #expect(order.neighbours(of: "a2").before == nil)
        #expect(order.neighbours(of: "a2").after?.id == "c1")
        try library.make(.readEntry(id: "a2", read: true))
        model.read(library.kept)
        order.take(model.texts)
        #expect(order.neighbours(of: "c1").before?.id == "a2", "what was read stays to go back to")
        #expect(order.neighbours(of: "a1").after == nil)
        #expect(order.neighbours(of: "gone").after == nil)
    }

    @Test func listsBySourceAndFolderWithCountsThatFollow() async throws {
        let library = filled().library()
        await library.sync()
        #expect(ids(library, .all) == ["a2", "c1", "b1", "a1"], "the newest first")
        #expect(ids(library, .source("a")) == ["a2", "a1"])
        #expect(ids(library, .folder("Science")) == ["a2", "b1", "a1"])
        let model = PeriodicalsModel()
        model.read(library.kept)
        #expect(model.sources.map(\.name) == ["Source a", "Source b", "Source c"])
        #expect(model.folders == ["Science"])
        #expect(model.unread(in: .all) == 4)
        #expect(model.unread(in: .folder("Science")) == 3)

        try library.make(.readEntry(id: "a2", read: true))
        model.read(library.kept)
        #expect(model.unread(in: .source("a")) == 1)
        #expect(model.unread(in: .all) == 3)
        #expect(ids(library, .all, unread: true) == ["c1", "b1", "a1"])
    }

    @Test func anEntryThatWasReadKeepsItsPlaceUntilTheListBeginsAnew() async throws {
        let library = filled().library()
        await library.sync()
        let model = PeriodicalsModel()
        model.read(library.kept)
        try library.make(.readEntry(id: "c1", read: true))
        model.read(library.kept)
        #expect(model.entries.map(\.id) == ["a2", "c1", "b1", "a1"])
        #expect(model.entries[1].isRead)
        model.begin(library.kept)
        #expect(model.entries.map(\.id) == ["a2", "b1", "a1"])
        model.show(.source("c"), .all, library.kept)
        #expect(model.entries.map(\.id) == ["c1"])
    }

    @Test func whatFollowsIsReadBeforeTheEnd() async throws {
        let server = Server()
        server.subscribe("a")
        for n in 1...60 { server.publish("e\(n)", in: "a", at: Double(n)) }
        let library = server.library()
        await library.sync()
        let model = PeriodicalsModel()
        model.read(library.kept)
        #expect(model.entries.count == 50)
        #expect(!model.isNearEnd("e60"))
        #expect(model.isNearEnd("e15"))
        model.more(library.kept)
        #expect(model.entries.count == 60)
        #expect(!model.isNearEnd("e1"), "there is nothing more")
    }

    @Test func whatWasSavedIsAListOfItsOwn() async throws {
        let server = filled()
        let library = server.library()
        await library.sync()
        let model = PeriodicalsModel()
        model.show(.all, .saved, library.kept)
        #expect(model.entries.isEmpty)
        try library.make(.saveEntry(id: "a1", title: "Entry a1"))
        model.read(library.kept)
        #expect(model.entries.map(\.id) == ["a1"])
        model.show(.source("b"), .saved, library.kept)
        #expect(model.entries.isEmpty)
    }

    @Test func aPostWithoutATitleIsNamedByItsWords() {
        let server = filled()
        var entry = server.entries["a1"]!
        entry.title = nil
        #expect(entry.name == "example.com/a1")
        entry.summary = "A short post"
        #expect(entry.name == "A short post")
        entry.summary = String(repeating: "word ", count: 40)
        #expect(entry.name.count < 90 && entry.name.hasSuffix("word…"))
        entry.author = "Source a"
        #expect(!entry.metaInSource("Source a").contains("Source a"), "it is not said twice")
        entry.author = "Ada"
        #expect(entry.metaInSource("Source a").hasPrefix("Ada · "))
    }

    @Test func aSourceSaysWhatIsWrongInWords() {
        let server = filled()
        var source = server.sources["a"]!
        source.error = "The feed answered 404."
        #expect(source.trouble == nil, "it is read again")
        source.status = .failing
        #expect(source.trouble == "The feed is no longer there.")
        source.error = "the source could not be read (TypeError: fetch failed)"
        #expect(source.trouble == "It could not be read the last time.")
    }

    @Test func anEntryLeavesOnItsDayWithoutBeingToldSo() async throws {
        let server = filled()
        server.publish("old", in: "a", at: 9, expires: milliseconds() + 2000)
        let library = server.library()
        await library.sync()
        #expect(library.kept.entry("old") != nil)
        try library.kept.keep(text: Data("{}".utf8), ofEntry: "old", .feed)
        server.isAway = true
        try await Task.sleep(for: .milliseconds(2100))
        #expect(library.kept.entry("old") == nil)
        #expect(!ids(library, .all).contains("old"))
        #expect(library.kept.unread()["a"] == 2)
        server.isAway = false
        server.entries["old"] = nil
        await library.sync()
        #expect(library.kept.text("old", .feed) == nil, "its text goes with it")
    }

    // MARK: Reading

    @Test func theNewestEntriesOpenWithoutAConnection() async throws {
        let server = filled()
        let library = server.library()
        await library.refresh()
        try await readAhead(library, "a1")
        #expect(
            server.asked.filter { $0.path.hasSuffix("/content") }.allSatisfy {
                $0.query == "origin=feed"
            }, "no page is read before it is asked for")
        server.isAway = true
        let model = EntryModel(id: "a2", library: library)
        await model.load()
        #expect(model.said?.origin == .feed)
        #expect(model.failure == nil)
        #expect(model.note == nil)
        #expect(library.kept.entry("a2")?.isRead == true, "opening it reads it")
    }

    @Test func aShortEntryOpensAsItsPageAndGoesBackToTheFeeds() async throws {
        let server = filled()
        server.publish("short", in: "a", at: 8, kind: .excerpt)
        let library = server.library()
        await library.sync()
        let model = EntryModel(id: "short", library: library)
        await model.load()
        #expect(model.said?.origin == .page)
        #expect(!model.isReadingPage)
        await model.change(to: .feed)
        #expect(model.said?.origin == .feed)
        // Both are kept now.
        server.isAway = true
        let again = EntryModel(id: "short", library: library)
        await again.load()
        #expect(again.said?.origin == .page)
        await again.change(to: .feed)
        #expect(again.said?.origin == .feed)
    }

    @Test func aPageThatCannotBeReadLeavesTheFeedsTextAndSaysWhy() async throws {
        let server = filled()
        server.publish("short", in: "a", at: 8, kind: .excerpt)
        let library = server.library()
        await library.refresh()
        try await readAhead(library, "short")
        server.isAway = true
        let model = EntryModel(id: "short", library: library)
        await model.load()
        #expect(model.said?.origin == .feed)
        #expect(model.note?.hasPrefix("The full page could not be read.") == true)
    }

    @Test func aTextTheFeedSentAgainReplacesTheKeptOne() async throws {
        let server = filled()
        let library = server.library()
        await library.refresh()
        try await readAhead(library, "a2")
        server.instead = { asked in
            asked.path == "/entries/a2/content" ? (Server.text("a2", "feed", words: 99), 200) : nil
        }
        let model = EntryModel(id: "a2", library: library)
        await model.load()
        #expect(model.said?.words == 99)
    }

    // MARK: Looked for, and marked beside one

    @Test func aListIsNarrowedByTitleAndBySource() async throws {
        let server = filled()
        server.entries["a2"]?.title = "Café culture"
        server.entries["b1"]?.title = nil
        server.entries["b1"]?.summary = "On coffee"
        let library = server.library()
        await library.sync()
        server.isAway = true
        func found(_ words: String, unread: Bool = false) -> [String] {
            library.kept.entries(.all, unread: unread, words: words, limit: 9).map(\.id)
        }
        #expect(found("cafe") == ["a2"])
        #expect(found("COFFEE") == ["b1"], "a post without a title is its own words")
        #expect(found("source a") == ["a2", "a1"], "by the name of its source")
        #expect(found("source cafe") == ["a2"], "one word in each")
        #expect(found("entry_") == [], "no sign means anything else")
        let model = PeriodicalsModel()
        model.show(.folder("Science"), .unread, library.kept)
        model.look(for: " source ", library.kept)
        #expect(model.entries.map(\.id) == ["a2", "b1", "a1"], "within what is shown")
        try library.make(.readEntry(id: "b1", read: true))
        model.read(library.kept)
        #expect(model.entries.map(\.id) == ["a2", "b1", "a1"], "what was read keeps its place")
        model.look(for: "", library.kept)
        #expect(model.entries.map(\.id) == ["a2", "a1"])
    }

    @Test func whatIsOlderOrNewerIsMarkedAndTakenBackAsOne() async throws {
        let server = filled()
        // The same moment as another: the list puts them by their id.
        server.publish("c0", in: "c", at: 3)
        let library = server.library()
        await library.sync()
        let model = PeriodicalsModel()
        model.show(.all, .all, library.kept)
        #expect(model.entries.map(\.id) == ["a2", "c0", "c1", "b1", "a1"])
        let middle = model.entries[2]
        #expect(model.unread(.older, middle, library.kept) == ["b1", "a1"])
        #expect(model.unread(.newer, middle, library.kept) == ["a2", "c0"])
        #expect(model.unread(.older, model.entries[1], library.kept) == ["c1", "b1", "a1"])
        model.show(.folder("Science"), .all, library.kept)
        #expect(model.unread(.older, model.entries[0], library.kept) == ["b1", "a1"], "of this list alone")
        model.look(for: "a1", library.kept)
        #expect(model.unread(.older, middle, library.kept) == ["a1"], "and of what was looked for")

        server.isAway = true
        try library.make(.readThese(entries: ["b1", "a1"], read: true))
        #expect(ids(library, .all, unread: true) == ["a2", "c0", "c1"])
        try library.make(.readThese(entries: ["b1", "a1"], read: false))
        #expect(ids(library, .all, unread: true) == ["a2", "c0", "c1", "b1", "a1"])
        #expect(library.kept.waiting().count == 2, "the second does not take the place of another")
        server.isAway = false
        await library.sync()
        #expect(server.changes.map(\.path) == ["/entries/read", "/entries/read"])
        #expect(server.changes.map { $0.body["ids"] as? [String] } == [["b1", "a1"], ["b1", "a1"]])
        #expect(server.changes.map { $0.body["read"] as? Bool } == [true, false])
    }

    // MARK: Changes made offline

    @Test func whatIsMarkedOfflineIsSentLaterAndOnlyTheLastOfAnEntry() async throws {
        let server = filled()
        let library = server.library()
        await library.sync()
        server.isAway = true
        try library.make(.readEntry(id: "a1", read: true))
        try library.make(.readEntry(id: "a1", read: false))
        try library.make(.readEntry(id: "b1", read: true))
        #expect(library.unsent == 0, "nothing a member would miss")
        let before = try #require(library.kept.newestUnread(.source("a")))
        #expect(before == 4)
        try library.make(.readEntries(source: "a", folder: nil, before: before))
        #expect(library.kept.newestUnread(.source("a")) == nil)
        #expect(ids(library, .all, unread: true) == ["c1"])
        server.isAway = false
        await library.sync()
        #expect(
            server.changes.map(\.path) == ["/entries/a1/read", "/entries/b1/read", "/entries/read"])
        #expect(server.changes[0].body["read"] as? Bool == false)
        #expect(server.changes[2].body["source"] as? String == "a")
        #expect(server.changes[2].body["before"] as? Int == 4)
        for change in server.changes {
            #expect(Int(change.headers["Change-Age"] ?? "") != nil)
        }
        #expect(library.kept.waiting().isEmpty)
    }

    @Test func aFolderIsMarkedAndWhatWasMarkedUnreadLaterIsNot() async throws {
        let server = filled()
        let library = server.library()
        await library.sync()
        server.isAway = true
        try library.make(.readEntries(source: nil, folder: "Science", before: 4))
        try library.make(.readEntry(id: "b1", read: false))
        #expect(ids(library, .all, unread: true) == ["c1", "b1"])
    }

    @Test func anotherAnswerUndoesNothingThatWasDoneAfterMarkingAll() async throws {
        let server = filled()
        server.save("a")
        let library = server.library()
        await library.sync()
        server.isAway = true
        try library.make(.move(item: "a", shelf: .done))
        try library.make(.readEntries(source: nil, folder: "Science", before: 4))
        try library.make(.readEntry(id: "b1", read: false))
        let item = try #require(library.kept.item("a"))
        try library.kept.settle(try #require(library.kept.next()), .item(item))
        #expect(ids(library, .all, unread: true) == ["c1", "b1"])
    }

    @Test func savingOfflineSavesLater() async throws {
        let server = filled()
        let library = server.library()
        await library.sync()
        server.isAway = true
        try library.make(.saveEntry(id: "c1", title: "Entry c1"))
        #expect(library.kept.entry("c1")?.isSaved == true)
        #expect(library.unsent == 1)
        server.isAway = false
        await library.sync()
        #expect(library.kept.entry("c1")?.itemId == "saved-c1")
        #expect(library.kept.item("saved-c1") != nil)
        #expect(library.unsent == 0)
    }

    @Test func aSaveThatCannotBeMadeIsSaidAndHoldsUpNothing() async throws {
        let server = filled()
        let library = server.library()
        var said: [String] = []
        library.say = { said.append($0) }
        await library.sync()
        server.instead = { asked in
            guard asked.path.hasSuffix("/save") else { return nil }
            return asked.path.contains("a1")
                ? (#"{"error":"not found"}"#, 404) : (#"{"error":"Save this again tomorrow."}"#, 403)
        }
        try library.make(.saveEntry(id: "a1", title: "One"))
        await library.sync()
        try library.make(.saveEntry(id: "c1", title: "Two"))
        await library.sync()
        #expect(
            said == [
                "Could not save “One” to your library.",
                "Could not save “Two” to your library. Save this again tomorrow.",
            ])
        #expect(library.kept.waiting().isEmpty)
        #expect(library.failure == nil)
        #expect(library.kept.entry("c1")?.isSaved == false, "it is as the API has it")
    }

    // MARK: Subscriptions

    @Test func subscribesToWhatWasChosenAndUnsubscribes() async throws {
        let server = filled()
        let library = server.library()
        await library.sync()
        try await library.subscribe("feed", ["url": "https://new.example/feed"])
        #expect(library.kept.source("new") != nil)
        let sent = try #require(server.changes.first { $0.path == "/sources" })
        #expect(sent.body["kind"] as? String == "feed")
        #expect((sent.body["settings"] as? [String: String])?["url"] == "https://new.example/feed")

        try library.kept.keep(text: Data("{}".utf8), ofEntry: "a1", .feed)
        let model = PeriodicalsModel()
        model.show(.source("a"), .unread, library.kept)
        try await library.unsubscribe(try #require(library.kept.source("a")))
        #expect(ids(library, .all) == ["c1", "b1"])
        #expect(library.kept.text("a1", .feed) == nil)
        model.read(library.kept)
        #expect(model.scope == .all, "a list of what is gone shows the rest")
        #expect(model.entries.map(\.id) == ["c1", "b1"])

        server.isAway = true
        await #expect(throws: Failure.unreachable) {
            try await library.unsubscribe(try #require(library.kept.source("c")))
        }
        #expect(library.kept.source("c") != nil)
    }

    @Test func onlyWhatWasChangedOfASourceIsSent() async throws {
        let server = filled()
        let library = server.library()
        await library.sync()
        let source = try #require(library.kept.source("a"))
        var form = SourceForm(source)
        #expect(form.changes(from: source).isEmpty)
        form.name = " Mine "
        form.folder = nil
        #expect(form.changes(from: source) == ["title": "Mine", "folder": nil])
        try await library.change(source, form.changes(from: source))
        let sent = try #require(server.changes.last { $0.method == "PATCH" })
        #expect(sent.path == "/sources/a")
        #expect(sent.body["title"] as? String == "Mine")
        #expect(sent.body["folder"] is NSNull, "taken out of its folder, not left in it")
        #expect(sent.body["content"] == nil)
        #expect(library.kept.source("a")?.name == "Mine")
        #expect(ids(library, .folder("Science")) == ["b1"])
    }

    @Test func aCheckBringsWhatIsNew() async throws {
        let server = filled()
        let library = server.library()
        library.checkPoll = .milliseconds(5)
        await library.sync()
        try await library.check(try #require(library.kept.source("a")))
        #expect(library.kept.entry("checked") != nil)
        #expect(library.kept.source("a")?.lastCheckedAt == 7)
        server.isAway = true
        await #expect(throws: Failure.unreachable) {
            try await library.check(try #require(library.kept.source("a")))
        }
    }

    @Test func aListFromAnotherReaderSaysWhatCameOfIt() async throws {
        let server = filled()
        let library = server.library()
        let list = FileManager.default.temporaryDirectory.appending(path: "\(UUID()).opml")
        try Data("<opml/>".utf8).write(to: list)
        defer { try? FileManager.default.removeItem(at: list) }
        server.instead = { asked in
            guard asked.path == "/sources/import" else { return nil }
            server.subscribe("listed")
            return (
                #"{"sources":[{"address":"https://listed.example/feed","title":null,"outcome":"added","reason":null,"sourceId":"listed"}]}"#,
                200
            )
        }
        let report = try await library.importSources("feed", list)
        #expect(report.sources.map(\.outcome) == ["added"])
        #expect(server.asked.first { $0.path == "/sources/import" }?.query == "kind=feed")
        #expect(library.kept.source("listed") != nil)
    }

    @Test func aSourceLeftElsewhereLeavesThePhoneWithItsEntries() async throws {
        let server = filled()
        let library = server.library()
        await library.sync()
        server.sources["a"] = nil
        server.entries = server.entries.filter { $0.value.sourceId != "a" }
        server.gone = [SyncGone(entity: "source", id: "a")]
        await library.sync()
        #expect(ids(library, .all) == ["c1", "b1"])
        #expect(library.kept.unread()["a"] == nil)
    }

    @Test func signingOutTakesPeriodicalsOffThePhone() async throws {
        let library = filled().library()
        await library.sync()
        try library.kept.keep(text: Data("{}".utf8), ofEntry: "a1", .feed)
        library.leave(withChanges: false)
        #expect(library.kept.sources.isEmpty)
        #expect(ids(library, .all).isEmpty)
        #expect(library.kept.text("a1", .feed) == nil)
    }
}
