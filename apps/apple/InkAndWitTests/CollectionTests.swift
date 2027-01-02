import Foundation
import Testing

@testable import InkAndWit

/// The Collections on the phone: read and changed without a connection (decisions 1580 and 1581).
struct CollectionTests {
    private func filled() async -> (Server, Library) {
        let server = Server()
        for id in ["a", "b", "c"] { server.save(id) }
        server.collect("c1", "Talks", ["a", "b"], created: 10)
        server.collect("c2", "Essays", created: 20)
        let library = server.library()
        await library.sync()
        return (server, library)
    }

    private func sent(_ server: Server) -> [String] { server.changes.map { "\($0.method) \($0.path)" } }

    @Test func theyAreThereWithoutAConnection() async {
        let (server, library) = await filled()
        server.isAway = true
        let all = CollectionsModel(library: library)
        #expect(all.collections?.map(\.name) == ["Essays", "Talks"], "the one used last is first")
        #expect(all.collections?.map(\.itemCount) == [0, 2])
        let one = CollectionModel(id: "c1", library: library)
        #expect(one.items.map(\.id) == ["b", "a"], "what was put in last is first")
        try? library.make(.delete(item: "b"))
        one.read()
        all.read()
        #expect(one.items.map(\.id) == ["a"])
        #expect(all.collections?.last?.itemCount == 1)
    }

    @Test func untilTheyWereReadNothingIsSaidOfThem() async {
        let server = Server()
        server.isAway = true
        let library = server.library()
        let all = CollectionsModel(library: library)
        await all.load()
        #expect(all.collections == nil)
        #expect(all.failure == .unreachable)
        server.isAway = false
        await all.load()
        #expect(all.collections == [])
        #expect(all.failure == nil)
    }

    @Test func allOfItCanBeDoneWithoutAConnectionAndIsSentInOrder() async throws {
        let (server, library) = await filled()
        server.isAway = true
        let sheet = ItemCollectionsModel(item: "c", library: library)
        await sheet.load()
        #expect(sheet.collections?.map(\.name) == ["Essays", "Talks"])
        #expect(sheet.add("New ones"))
        let made = try #require(sheet.collections?.first { $0.name == "New ones" })
        #expect(sheet.chosen == [made.id])
        sheet.toggle(try #require(library.kept.collection("c1")))
        #expect(sheet.chosen == [made.id, "c1"])
        try library.rename(made, to: "Newer ones")
        try library.keep(made, fromPublication: true)
        let page = CollectionModel(id: made.id, library: library)
        #expect(page.collection?.name == "Newer ones")
        #expect(page.items.map(\.id) == ["c"])
        await library.sync()
        #expect(server.changes.isEmpty)
        #expect(library.unsent == 5)

        server.isAway = false
        await library.sync()
        #expect(
            sent(server) == [
                "POST /collections", "POST /collections/api-1/items", "POST /collections/c1/items",
                "PATCH /collections/api-1", "PATCH /collections/api-1",
            ])
        #expect(Set(server.changes.compactMap { $0.headers["Idempotency-Key"] }).count == 5)
        #expect(server.changes.allSatisfy { $0.headers["Change-Age"] != nil })
        #expect(server.collections["api-1"]?.notForPublication == true)
        // The page that is open goes on with the id the API gave it.
        page.read()
        sheet.read()
        #expect(page.collection?.id == "api-1")
        #expect(page.items.map(\.id) == ["c"])
        #expect(sheet.chosen == ["api-1", "c1"])
        #expect(library.kept.collections?.count == 3)
    }

    @Test func aPressTwiceSendsTheLastAlone() async throws {
        let (server, library) = await filled()
        server.isAway = true
        let talks = try #require(library.kept.collection("c1"))
        let page = CollectionModel(id: "c1", library: library)
        let undo = try page.takeOut(try #require(library.kept.item("a")))
        page.read()
        #expect(page.items.map(\.id) == ["b"])
        try undo()
        page.read()
        #expect(Set(page.items.map(\.id)) == ["a", "b"])
        try library.file("b", in: talks, false)
        server.isAway = false
        await library.sync()
        #expect(sent(server) == ["POST /collections/c1/items", "DELETE /collections/c1/items/b"])
        page.read()
        #expect(page.items.map(\.id) == ["a"])
    }

    @Test func oneRemovedElsewhereIsSaidOnceAndHoldsUpNothing() async throws {
        let (server, library) = await filled()
        var said: [String] = []
        library.say = { said.append($0) }
        server.isAway = true
        let talks = try #require(library.kept.collection("c1"))
        try library.file("c", in: talks, true)
        try library.keep(talks, fromPublication: true)
        try library.rename(talks, to: "Lectures")
        try library.make(.move(item: "a", shelf: .reference))
        server.collections["c1"] = nil
        server.filed = [:]
        server.gone = [SyncGone(entity: "collection", id: "c1")]
        server.isAway = false
        await library.sync()
        #expect(
            said == [
                "The Collection “Talks” was removed elsewhere. What you put in it is still in the library."
            ])
        #expect(server.items["a"]?.shelf == .reference)
        #expect(!library.hasWaiting)
        #expect(library.kept.collections?.map(\.id) == ["c2"])
        let page = CollectionModel(id: "c1", library: library)
        #expect(page.failure == CollectionModel.gone)
    }

    @Test func anItemThatIsGoneIsNoReasonToSayTheCollectionIs() async throws {
        let (server, library) = await filled()
        var said: [String] = []
        library.say = { said.append($0) }
        server.isAway = true
        try library.file("c", in: try #require(library.kept.collection("c1")), true)
        server.items["c"] = nil
        server.gone = [SyncGone(entity: "item", id: "c")]
        server.isAway = false
        await library.sync()
        #expect(said.isEmpty)
        #expect(!library.hasWaiting)
        #expect(library.kept.collections?.first { $0.id == "c1" }?.itemCount == 2)
    }

    @Test func aNameThatIsTakenIsSaid() async throws {
        let (server, library) = await filled()
        var said: [String] = []
        library.say = { said.append($0) }
        let talks = try #require(library.kept.collection("c1"))
        #expect(throws: Failure.nameTaken) { try library.rename(talks, to: "essays") }
        #expect(try library.makeCollection("ESSAYS") == "c2")
        server.isAway = true
        try library.rename(talks, to: "Books")
        try library.file("c", in: talks, true)
        server.collect("c3", "Books")
        server.isAway = false
        await library.sync()
        #expect(said == ["Could not rename “Talks” to “Books”. Another Collection has that name."])
        #expect(server.filed["c1 c"] != nil)
        #expect(library.kept.collection("c1")?.name == "Talks")
    }

    @Test func whatTheApiDidNotPutInIsNotInIt() async throws {
        let (server, library) = await filled()
        // It was taken out elsewhere after it was put in here, so the API leaves it out.
        server.instead = { $0.method == "POST" && $0.path == "/collections/c2/items" ? ("", 204) : nil }
        try library.file("a", in: try #require(library.kept.collection("c2")), true)
        #expect(library.kept.items(in: "c2").map(\.id) == ["a"])
        await library.sync()
        #expect(library.kept.items(in: "c2").isEmpty)
    }

    @Test func oneRemovedHereIsGoneAtOnce() async throws {
        let (server, library) = await filled()
        server.isAway = true
        let page = CollectionModel(id: "c1", library: library)
        try page.remove()
        page.read()
        #expect(page.failure == nil, "its page is on its way out, and says nothing")
        #expect(library.kept.collections?.map(\.id) == ["c2"])
        #expect(library.kept.item("a") != nil)
        server.isAway = false
        await library.sync()
        #expect(sent(server) == ["DELETE /collections/c1"])
        #expect(library.kept.collections?.map(\.id) == ["c2"])
    }

    @Test func theSuggestedOnesAreFirstAndRowsKeepTheirPlace() async throws {
        let (server, library) = await filled()
        server.suggested = ["c1"]
        let sheet = ItemCollectionsModel(item: "c", library: library)
        await sheet.load()
        #expect(sheet.collections?.map(\.id) == ["c1", "c2"])
        #expect(sheet.suggested == ["c1"])
        sheet.toggle(try #require(library.kept.collection("c2")))
        #expect(sheet.collections?.map(\.id) == ["c1", "c2"])
        #expect(sheet.chosen == ["c2"])
    }

    @Test func aLibraryOfAnEarlierVersionReadsThemAnew() async throws {
        let file = URL.temporaryDirectory.appending(path: "\(UUID()).sqlite")
        defer { try? FileManager.default.removeItem(at: file) }
        let path = file.path(percentEncoded: false)
        do {
            let (server, _) = await filled()
            let library = server.library(try Kept(path: path))
            await library.sync()
            try library.kept.keep(["old"], as: "collections")
            try library.kept.database.script(
                "DROP TABLE collections; DROP TABLE filed; PRAGMA user_version = 3;")
        }
        let kept = try Kept(path: path)
        #expect(kept.item("a") != nil, "the rest stays")
        #expect(kept.last("collections", as: [String].self) == nil)
        #expect(kept.collections == nil, "not read yet, which is not none")
        #expect(kept.cursor == nil)
    }
}
