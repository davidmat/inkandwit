import Foundation
import Testing

@testable import InkAndWit

/// The ways into the app, and what it does while it is not open (decisions 1401 to 1404).
struct ShellTests {
    private let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)

    private func signedIn(_ server: Server, _ waiting: Waiting? = nil) -> (AppModel, SessionStore) {
        let store = SessionStore(service: "test.\(UUID())")
        store.write("app.secret")
        let app = AppModel(
            api: API(base: URL(string: "https://api.example")!, transport: server), store: store,
            waiting: waiting, kept: Kept.inMemory(), permission: .given())
        return (app, store)
    }

    private func shared(_ url: String) -> Waiting {
        let waiting = Waiting(folder: folder, settings: UserDefaults(suiteName: UUID().uuidString)!)
        waiting.member = "ada"
        #expect(waiting.keep(url, html: nil))
        return waiting
    }

    private func saves(_ server: Server) -> Int {
        server.asked.count { $0.method == "POST" && $0.path == "/items" }
    }

    private func texts(_ server: Server) -> Int {
        server.asked.count { $0.path.hasSuffix("/content") }
    }

    private let saved = #"{"id":"x","type":"article","status":"queued","shelf":"reading"}"#

    // MARK: While the app is not open

    @Test func theLibraryIsInStepWhenTheAppWasNotOpened() async throws {
        let server = Server()
        server.instead = { [saved] in $0.path == "/items" ? (saved, 202) : nil }
        let waiting = shared("https://example.com/shared")
        let (app, store) = signedIn(server, waiting)
        defer { store.delete() }
        await app.refresh(toTheEnd: true)
        #expect(saves(server) == 1)
        // Saved on the web meanwhile.
        server.save("a")
        app.left()
        await app.refreshUnseen(isSparing: false)
        #expect(app.library.kept.item("a") != nil)
        #expect(app.library.kept.text("a") != nil, "read ahead")
    }

    @Test func whatItHasToSayWaitsUntilSomebodyLooks() async {
        let server = Server()
        server.instead = { [saved] in $0.path == "/items" ? (saved, 202) : nil }
        let (app, store) = signedIn(server, shared("https://example.com/shared"))
        defer { store.delete() }
        app.left()
        await app.refreshUnseen(isSparing: false)
        #expect(saves(server) == 1)
        #expect(app.notice == nil)
        app.cameBack()
        #expect(app.notice?.words == "Saved a link you shared offline.")
    }

    @Test func aPhoneThatIsSparedOnlySendsWhatWaits() async throws {
        let server = Server()
        server.save("a")
        let (app, store) = signedIn(server)
        defer { store.delete() }
        await app.refreshUnseen(isSparing: true)
        #expect(server.asked.allSatisfy { $0.path == "/me" }, "nothing waits, and nothing is read")
        await app.library.sync()
        server.isAway = true
        try app.library.make(.move(item: "a", shelf: .done))
        await app.library.sync()
        server.isAway = false
        await app.refreshUnseen(isSparing: true)
        #expect(server.items["a"]?.shelf == .done)
        #expect(texts(server) == 0)
    }

    @Test func aRefreshThatIsEndedEarlyIsNotWaitedForAndLosesNothing() async throws {
        let server = Server()
        server.save("a")
        let (app, store) = signedIn(server)
        defer { store.delete() }
        await app.library.sync()
        server.isAway = true
        try app.library.make(.move(item: "a", shelf: .done))
        await app.library.sync()
        let errand = Task {
            await orUntilStopped { try? await Task.sleep(for: .seconds(30)) }
        }
        try await Task.sleep(for: .milliseconds(20))
        let start = ContinuousClock.now
        errand.cancel()
        await errand.value
        #expect(ContinuousClock.now - start < .seconds(5))
        #expect(app.library.unsent == 1)
        server.isAway = false
        await app.library.sync()
        #expect(app.library.unsent == 0)
    }

    @Test func iOSKnowsTheErrandAndWhatIsHandedOverByTheirNames() throws {
        let info = try #require(Bundle.main.infoDictionary)
        #expect(info["BGTaskSchedulerPermittedIdentifiers"] as? [String] == [Errand.name])
        #expect((info["UIBackgroundModes"] as? [String])?.contains("fetch") == true)
        #expect(info["NSUserActivityTypes"] as? [String] == [AppLink.activity])
    }

    // MARK: Links

    @Test func aLinkToTheLibraryIsItsPlaceInTheApp() throws {
        let web = URL(string: "https://members.example")!
        func link(_ text: String) -> AppLink? { AppLink(URL(string: text)!, web: web) }
        #expect(link("https://members.example/items/a1") == .place(.item("a1")))
        #expect(link("https://members.example/items/a1?t=30") == .place(.item("a1")))
        #expect(
            link("https://members.example/items/a1#highlight-h-2") == .place(.item("a1", at: "h-2")))
        #expect(link("https://members.example/encyclopedia/p1/") == .place(.page("p1")))
        #expect(link("https://members.example/collections/c1") == .place(.collection("c1")))
        #expect(link("https://members.example/bulletin") == .bulletin)
        #expect(link("https://MEMBERS.example/chat") == .chat)
        for other in [
            "https://members.example/", "https://members.example/membership",
            "https://members.example/items", "https://members.example/encyclopedia",
            "https://members.example/items/a1/more", "https://example.com/items/a1",
            "https://members.example.com/items/a1", "http://members.example/items/a1",
            "inkandwit://signed-in?code=1",
        ] { #expect(link(other) == nil, "\(other)") }
        // There and back.
        for place in [LibraryPlace.item("a b/c"), .page("p1"), .collection("c1")] {
            let address = try #require(AppLink.address(of: place, web: web))
            #expect(AppLink(address, web: web) == .place(place))
        }
        #expect(AppLink.address(of: .entry("e"), web: web) == nil)
    }

    // MARK: A question from outside

    @Test func aQuestionIsHandedOverOnce() {
        let door = Doorbell()
        door.ask("Which trees?")
        #expect(door.way == .ask)
        #expect(door.takeQuestion() == "Which trees?")
        #expect(door.takeQuestion() == nil)
        door.ask("Another")
        door.place = .item("a")
        door.clear()
        #expect(door.way == nil)
        #expect(door.place == nil)
        #expect(door.takeQuestion() == nil)
    }

    // MARK: Undo

    @Test func undoneByAShakeItLeavesALaterNoticeAlone() async throws {
        let server = Server()
        server.save("a")
        let (app, store) = signedIn(server)
        defer { store.delete() }
        await app.library.sync()
        app.delete(try #require(app.library.kept.item("a")))
        let deleted = try #require(app.notice)
        #expect(deleted.act == "Delete")
        app.notice = Notice(words: "Saved.")
        app.undo(deleted)
        #expect(app.library.kept.item("a") != nil)
        #expect(app.notice?.words == "Saved.")
        #expect(app.undone == deleted.id)
    }
}
