import Foundation
import Testing

@testable import InkAndWit

struct KeptTests {
    private let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    private let words = Selection(
        quote: "a sentence", prefix: "", suffix: "", position: Position(start: 4, end: 14))

    /// The library's file on the phone: opened again, it is the app opened again.
    private func open() throws -> Kept {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return Kept.open(folder.appending(path: "library.sqlite"))
    }

    // MARK: Without a connection

    @Test func opensToTheLibraryWithNoNetworkAtAll() async throws {
        let server = Server()
        server.save("a", title: "On reading", created: 2)
        server.save("b", .reference)
        server.save("c", .stacks)
        do {
            let library = server.library(try open())
            await library.refresh()
            let model = ItemModel(id: "a", library: library)
            await model.load()
            _ = try model.add(words)
            #expect(await library.enrichment("a")?.summary == "In short")
            await library.sync()
        }
        server.isAway = true
        let library = server.library(try open())
        await library.refresh()
        #expect(library.failure == .unreachable)
        #expect(library.isWhole)
        #expect(library.me?.id == "ada")
        #expect(library.kept.items(.reading, limit: 9).map(\.id) == ["a"])
        #expect(library.kept.items(.reference, limit: 9).map(\.id) == ["b"])
        #expect(library.kept.items(limit: 9).count == 3)
        let model = ItemModel(id: "a", library: library)
        await model.load()
        #expect(model.failure == nil)
        #expect(model.content == Data(#"{"itemId":"a"}"#.utf8))
        #expect(model.highlights.map(\.id) == ["api-1"])
        #expect(await library.enrichment("a")?.summary == "In short")

        let unread = ItemModel(id: "c", library: library)
        await unread.load()
        #expect(unread.failure == .unreachable, "its text was never read here")
    }

    @Test func readsTheNewestOfReadingBeforeTheyAreOpened() async throws {
        let server = Server()
        server.save("a")
        server.save("b", .stacks)
        let library = server.library()
        await library.refresh()
        for _ in 0..<100 where library.kept.enrichment("a") == nil {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(library.kept.text("a")?.isCurrent == true)
        #expect(library.kept.enrichment("a") != nil)
        #expect(library.kept.text("b") == nil)
    }

    @Test func searchesTitlesHighlightsAndNotes() async throws {
        let server = Server()
        server.save("a", title: "Über das Café")
        server.save("b", title: "Another thing")
        let library = server.library()
        await library.sync()
        server.isAway = true
        let model = ItemModel(id: "b", library: library)
        await model.load()
        let highlight = try model.add(words)
        try model.write("Remember the harbour", on: highlight)
        #expect(library.kept.search("cafe uber").map(\.itemId) == ["a"])
        #expect(library.kept.search("SENTENCE").map(\.kind) == [.highlight])
        #expect(library.kept.search("harbour").map(\.kind) == [.note])
        #expect(library.kept.search("cafe harbour").isEmpty)
        #expect(library.kept.search("  ").isEmpty)
        try library.make(.delete(item: "b"))
        #expect(library.kept.search("harbour").isEmpty)
    }

    // MARK: Changes made offline

    @Test func whatIsDoneOfflineShowsAtOnceAndIsSentInOrderAfterTheAppWasClosed() async throws {
        let server = Server()
        server.save("a")
        server.save("b")
        do {
            let library = server.library(try open())
            await library.sync()
            server.isAway = true
            let model = ItemModel(id: "a", library: library)
            await model.load()
            let highlight = try model.add(words)
            try model.write("First", on: highlight)
            try model.write("Second", on: highlight)
            model.place(.init(offset: 10, fraction: 0.2, isSettled: true))
            model.place(.init(offset: 30, fraction: 0.5, isSettled: true))
            try library.make(.move(item: "b", shelf: .done))
            await library.sync()
            #expect(model.note(on: highlight.id)?.body == "Second")
            #expect(library.kept.item("b")?.shelf == .done)
        }
        let library = server.library(try open())
        #expect(library.kept.item("a")?.readingOffset == 30)
        #expect(library.kept.notes("a").map(\.body) == ["Second"])
        #expect(library.unsent == 4)

        server.isAway = false
        await library.sync()
        #expect(
            server.changes.map { "\($0.method) \($0.path)" } == [
                "POST /items/a/highlights", "POST /notes", "PATCH /notes/api-2",
                "PUT /items/a/progress", "PUT /items/b/shelf",
            ])
        #expect(server.changes[1].body["targetId"] as? String == "api-1")
        #expect(server.changes[3].body["offset"] as? Int == 30, "only the last place is sent")
        for change in server.changes {
            #expect(change.headers["Library-User"] == "ada")
            #expect(change.headers["Idempotency-Key"]?.isEmpty == false)
            #expect(Int(change.headers["Change-Age"] ?? "") != nil)
        }
        #expect(library.unsent == 0)
        #expect(library.kept.highlights("a").map(\.id) == ["api-1"])
        #expect(library.kept.notes("a").map(\.targetId) == ["api-1"])
    }

    @Test func aNoteIsWrittenOnAHighlightThatGotItsIdMeanwhile() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        await library.sync()
        let model = ItemModel(id: "a", library: library)
        await model.load()
        // The sheet is open on the highlight while the API gives it an id.
        let shown = try model.add(words)
        await library.sync()
        model.read()
        try model.write("Mine", on: shown)
        await library.sync()
        model.read()
        #expect(model.note(on: shown.id)?.body == "Mine")
        #expect(server.notes.values.map(\.targetId) == ["api-1"])
    }

    @Test func whatWaitsStaysOnTopOfWhatTheAPISays() async throws {
        let server = Server()
        server.save("a")
        server.save("b")
        let library = server.library()
        await library.sync()
        // The API takes no move now, and is asked for what changed all the same.
        server.instead = { $0.method == "PUT" ? (#"{"error":"busy"}"#, 503) : nil }
        try library.make(.move(item: "a", shelf: .done))
        server.items["b"]?.title = "New title"
        await library.sync()
        #expect(library.kept.item("a")?.shelf == .done)
        #expect(library.kept.item("b")?.title == "New title")
        #expect(library.unsent == 1)
        let keys = Set(server.changes.map { $0.headers["Idempotency-Key"] })
        server.instead = { _ in nil }
        await library.sync()
        #expect(library.unsent == 0)
        #expect(Set(server.changes.map { $0.headers["Idempotency-Key"] }) == keys, "one change")
    }

    @Test func aRefusalIsSaidAndHoldsUpNothing() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        var said: [String] = []
        library.say = { said.append($0) }
        await library.sync()
        server.isAway = true
        let model = ItemModel(id: "a", library: library)
        await model.load()
        let highlight = try model.add(words)
        try model.write("What I thought", on: highlight)
        try library.make(.move(item: "a", shelf: .stacks))
        server.isAway = false
        server.instead = {
            $0.path.hasSuffix("/highlights") && $0.method == "POST"
                ? (#"{"error":"quote not found"}"#, 422) : nil
        }
        await library.sync()
        #expect(said == ["Could not save your note “What I thought”."])
        #expect(server.items["a"]?.shelf == .stacks)
        #expect(library.kept.highlights("a").isEmpty)
        #expect(library.kept.notes("a").isEmpty)
        #expect(library.unsent == 0)
    }

    @Test func aRefusedMoveIsTakenBack() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        var said: [String] = []
        library.say = { said.append($0) }
        await library.sync()
        server.instead = { $0.method == "PUT" ? (#"{"error":"no"}"#, 400) : nil }
        try library.make(.move(item: "a", shelf: .done))
        await library.sync()
        #expect(said == ["Could not move an item."])
        #expect(library.kept.item("a")?.shelf == .reading)
    }

    @Test func aChangeToWhatWasDeletedElsewhereGoesQuietly() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        var said: [String] = []
        library.say = { said.append($0) }
        await library.sync()
        server.isAway = true
        try library.make(.move(item: "a", shelf: .done))
        server.items = [:]
        server.gone = [SyncGone(entity: "item", id: "a")]
        server.isAway = false
        await library.sync()
        #expect(said.isEmpty)
        #expect(library.kept.item("a") == nil)
        #expect(library.unsent == 0)
    }

    @Test func aNoteWrittenElsewhereMeanwhileIsKeptBesideThisOne() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        await library.sync()
        let model = ItemModel(id: "a", library: library)
        await model.load()
        _ = try model.add(words)
        await library.sync()
        model.read()
        server.isAway = true
        try model.write("From the phone", on: try #require(model.highlights.first))
        server.notes["n"] = Note(
            id: "n", itemId: "a", targetType: .highlight, targetId: "api-1", body: "From the web",
            createdAt: 5, updatedAt: 5)
        server.isAway = false
        server.instead = {
            $0.method == "POST" && $0.path == "/notes"
                ? (#"{"error":"this highlight already has a note"}"#, 409) : nil
        }
        await library.sync()
        #expect(library.kept.notes("a").map(\.body) == ["From the web\n\nFrom the phone"])
        #expect(library.unsent == 0)
    }

    @Test func givesUpOnlyOnWhatFailedForADay() {
        let day = 24.0 * 3_600_000
        func outcome(_ status: Int?, failures: Int = 0, since: Double? = nil, _ edit: Edit = .move(item: "a", shelf: .done))
            -> Library.Outcome
        {
            let waiting = WaitingEdit(
                place: 1, key: "k", edit: edit, made: 0, failures: failures, firstFailedAt: since)
            return Library.Outcome(Failure(words: "", status: status), of: waiting, now: 2 * day)
        }
        #expect(outcome(nil, failures: 99, since: 0) == .away)
        #expect(outcome(401) == .away)
        #expect(outcome(500) == .later)
        #expect(outcome(409) == .later)
        #expect(outcome(500, failures: 4, since: 0) == .refused)
        #expect(outcome(500, failures: 4, since: 1.5 * day) == .later)
        #expect(outcome(404) == .gone)
        #expect(outcome(404, .editNote(id: "n", item: "a", body: "Words")) == .refused)
        #expect(outcome(422) == .refused)
    }

    // MARK: The whole library again

    @Test func whatTheWholeLibraryDoesNotNameLeavesThePhone() async throws {
        let server = Server()
        server.save("a")
        server.save("b")
        do {
            let library = server.library(try open())
            await library.sync()
            #expect(library.kept.items(limit: 9).count == 2)
        }
        server.items["b"] = nil
        // A newer build of the app reads the library again from the start.
        let kept = try Kept(
            path: folder.appending(path: "library.sqlite").path(percentEncoded: false), build: "next")
        #expect(kept.cursor == nil)
        #expect(kept.items(limit: 9).count == 2, "and shows what it has until then")
        let library = server.library(kept)
        await library.sync()
        #expect(library.kept.items(limit: 9).map(\.id) == ["a"])
    }

    @Test func aDamagedFileIsMadeAnew() async throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data(repeating: 7, count: 9000).write(to: folder.appending(path: "library.sqlite"))
        let server = Server()
        server.save("a")
        let library = server.library(try open())
        await library.sync()
        #expect(try open().items(limit: 9).map(\.id) == ["a"])
    }

    // MARK: Whose it is

    private func signedIn(_ server: Server, _ kept: Kept) -> (AppModel, SessionStore) {
        let store = SessionStore(service: "test.\(UUID())")
        #expect(store.write("app.secret"))
        let api = API(base: URL(string: "https://api.example")!, transport: server)
        let app = AppModel(
            api: api, store: store, waiting: nil, kept: kept, permission: .given())
        return (app, store)
    }

    @Test func theLibraryIsReadAgainOnlyWhenAConnectionCameBack() async throws {
        let server = Server()
        server.save("a")
        let (app, store) = signedIn(server, try open())
        defer { store.delete() }
        await app.refresh()
        let asked = server.asked.count { $0.path == "/sync" }
        // iOS says where the connection stands as soon as it is asked, and with every change of it.
        await app.network(isThere: true)
        await app.network(isThere: true)
        #expect(server.asked.count { $0.path == "/sync" } == asked)
        await app.network(isThere: false)
        await app.network(isThere: true)
        #expect(server.asked.count { $0.path == "/sync" } > asked)
    }

    @Test func aRecordingEndsWhenItsItemIsReadOrArchived() async throws {
        let server = Server()
        server.save("a")
        server.save("b")
        let (app, store) = signedIn(server, try open())
        defer { store.delete() }
        await app.refresh()
        let heard = try #require(app.library.kept.item("a"))
        let other = try #require(app.library.kept.item("b"))
        let sound = URL(string: "https://example.com/a.mp3")!
        app.listen(to: Player(.audio(sound), title: "A", artist: ""), of: heard)
        app.move(other, to: .done)
        app.move(heard, to: .reference)
        #expect(app.listening != nil)
        app.move([try #require(app.library.kept.item("a")), other], to: .stacks)
        #expect(app.listening == nil)
    }

    @Test func whatWasJustDoneIsSentWhenTheAppIsLeft() async throws {
        let server = Server()
        server.save("a")
        let (app, store) = signedIn(server, try open())
        defer { store.delete() }
        await app.refresh()
        try app.library.make(.place(item: "a", offset: 12, fraction: 0.3, page: nil))
        await app.finish()
        #expect(server.items["a"]?.readingOffset == 12)
        #expect(!app.library.hasWaiting)
    }

    @Test func severalItemsAreMovedWithOneUndo() async throws {
        let server = Server()
        server.save("a")
        server.save("b", .stacks)
        server.save("c", .done)
        let (app, store) = signedIn(server, try open())
        defer { store.delete() }
        await app.refresh()
        let kept = app.library.kept
        app.move(kept.items(limit: 9), to: .done)
        #expect(app.notice?.words == "Marked 2 items as read.", "one was read already")
        #expect(kept.items(.done, limit: 9).count == 3)
        app.undo(try #require(app.notice))
        #expect(kept.item("a")?.shelf == .reading)
        #expect(kept.item("b")?.shelf == .stacks)
        #expect(kept.item("c")?.shelf == .done)
        app.delete(kept.items(limit: 9))
        #expect(app.notice?.words == "Deleted 3 items.")
        #expect(kept.items(limit: 9).isEmpty)
        app.undo(try #require(app.notice))
        #expect(kept.items(limit: 9).count == 3)
        await app.library.sync()
    }

    @Test func signingOutTakesTheLibraryAndWhatWaitsOffThePhone() async throws {
        let server = Server()
        server.save("a")
        let (app, _) = signedIn(server, try open())
        await app.refresh()
        #expect(app.me?.id == "ada")
        server.isAway = true
        try app.library.make(.move(item: "a", shelf: .done))
        #expect(await app.stillWaiting() == 1, "asked about first")
        server.isAway = false
        #expect(await app.stillWaiting(sending: false) == 1, "taking the yes back sends nothing")
        #expect(server.changes.isEmpty)
        await app.signOut()
        let kept = try open()
        #expect(kept.items(limit: 9).isEmpty)
        #expect(kept.waiting().isEmpty)
        #expect(kept.me == nil)
    }

    @Test func theLastSearchesStayOnThePhoneUntilSigningOut() async throws {
        let server = Server()
        let (app, _) = signedIn(server, try open())
        await app.refresh()
        for words in ["trees", "", "undo", "Trees "] {
            app.library.remember(search: SearchAsk(words: words))
        }
        #expect(app.library.kept.searches.map(\.words) == ["Trees", "undo"])
        for number in 1...9 { app.library.remember(search: SearchAsk(words: "\(number)")) }
        #expect(app.library.kept.searches.count == 8)
        app.library.kept.forget(search: SearchAsk(words: "9"))
        #expect(app.library.kept.searches.first?.words == "8")
        await app.signOut()
        #expect(try open().searches.isEmpty)
        app.library.remember(search: SearchAsk(words: "nobody's"))
        #expect(app.library.kept.searches.isEmpty)
    }

    /// What the iPhone's search was told, in place of it.
    private actor Told: PhoneIndex {
        private(set) var titles: [String: String] = [:]
        func add(_ things: [Findable]) -> Bool {
            for thing in things { titles[thing.id] = thing.title }
            return true
        }
        func remove(_ ids: [String]) -> Bool {
            for id in ids { titles[id] = nil }
            return true
        }
        func clear() -> Bool {
            titles = [:]
            return true
        }
    }

    @Test func theIPhonesSearchFollowsTheLibraryAndIsEmptiedAtSigningOut() async throws {
        let server = Server()
        server.save("a")
        server.save("b")
        let told = Told()
        let store = SessionStore(service: "test.\(UUID())")
        #expect(store.write("app.secret"))
        let app = AppModel(
            api: API(base: URL(string: "https://api.example")!, transport: server), store: store,
            waiting: nil, kept: try open(), permission: .given(), index: told)
        defer { store.delete() }
        await app.refresh()
        app.phoneSearch.tell(app.library.kept)
        await app.phoneSearch.running?.value
        #expect(await told.titles.keys.sorted() == ["a", "b"])
        app.delete(try #require(app.library.kept.item("a")))
        app.phoneSearch.tell(app.library.kept)
        await app.phoneSearch.running?.value
        #expect(await told.titles.keys.sorted() == ["b"])
        await app.signOut()
        await app.phoneSearch.running?.value
        #expect(await told.titles.isEmpty)
    }

    @Test func thePermissionForAIEndsWithTheSession() async throws {
        let server = Server()
        server.save("a")
        let name = "permission-test"
        let settings = try #require(UserDefaults(suiteName: name))
        settings.removePersistentDomain(forName: name)
        defer { settings.removePersistentDomain(forName: name) }
        let store = SessionStore(service: "app.inkandwit.test.permission")
        #expect(store.write("app.secret"))
        defer { store.delete() }
        let api = API(base: URL(string: "https://api.example")!, transport: server)
        let app = AppModel(
            api: api, store: store, waiting: nil, kept: try open(),
            permission: Permission(settings: settings))
        #expect(app.isSignedIn)
        #expect(!app.isAllowed)
        // The phone's connection comes back while the member is asked.
        await app.refresh()
        await app.saveWaiting()
        #expect(server.asked.isEmpty, "nothing is read or sent before the yes")
        app.allow()
        #expect(app.isAllowed)
        await app.refresh()
        #expect(app.me?.id == "ada")
        #expect(Permission(settings: settings).isGiven, "the share sheet reads it there")
        await app.signOut()
        #expect(!app.isAllowed)
        #expect(!app.hasEnded, "who signs out knows why")
        #expect(!Permission(settings: settings).isGiven)
    }

    @Test func aSessionEndedElsewhereLeavesOnlyWhatWaitsForTheSameMember() async throws {
        let server = Server()
        server.save("a")
        let (app, store) = signedIn(server, try open())
        defer { store.delete() }
        await app.refresh()
        server.isAway = true
        try app.library.make(.move(item: "a", shelf: .done))
        await app.library.sync()
        server.isAway = false
        server.instead = { _ in (#"{"error":"sign in first"}"#, 401) }
        await app.library.sync()
        #expect(!app.isSignedIn)
        #expect(app.hasEnded, "the page for signing in says why it is there")
        let kept = try open()
        #expect(kept.items(limit: 9).isEmpty)
        #expect(kept.waiting().count == 1)

        try kept.belong(to: Me(id: "ada", name: "Ada", admin: false))
        #expect(kept.waiting().count == 1)
        try kept.belong(to: Me(id: "bob", name: "Bob", admin: false))
        #expect(kept.waiting().isEmpty)
    }
}
