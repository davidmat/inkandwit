import Foundation
import Testing

@testable import InkAndWit

/// What keeps the app quick and its library whole on a phone that is offline now and then
/// (decisions 1370 to 1374).
struct SteadyTests {
    private func settles(_ isSo: () -> Bool) async throws {
        for _ in 0..<200 where !isSo() { try await Task.sleep(for: .milliseconds(10)) }
        #expect(isSo())
    }

    // MARK: Again by itself

    @Test func aChangeThatWasNotTakenIsSentAgainByItself() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        library.waits = [.milliseconds(20)]
        await library.sync()
        var isBusy = true
        server.instead = { $0.method == "PUT" && isBusy ? (#"{"error":"busy"}"#, 503) : nil }
        try library.make(.move(item: "a", shelf: .done))
        await library.sync()
        #expect(library.unsent == 1)
        isBusy = false
        try await settles { library.unsent == 0 }
        #expect(server.items["a"]?.shelf == .done)
    }

    @Test func aLibraryThatCouldNotBeReadIsReadAgainByItself() async throws {
        let server = Server()
        server.save("a")
        server.isAway = true
        let library = server.library()
        library.waits = [.milliseconds(20), .milliseconds(40)]
        await library.sync()
        #expect(library.failure == .unreachable)
        server.isAway = false
        try await settles { library.isWhole }
        #expect(library.failure == nil)
        let asked = server.asked.count
        try await Task.sleep(for: .milliseconds(120))
        #expect(server.asked.count == asked, "and then it is left alone")
    }

    @Test func nobodyIsAskedForAnythingAfterSigningOut() async throws {
        let server = Server()
        server.isAway = true
        let library = server.library()
        library.waits = [.milliseconds(20)]
        await library.sync()
        library.leave(withChanges: true)
        library.api.token = nil
        server.isAway = false
        try await Task.sleep(for: .milliseconds(100))
        #expect(server.asked.isEmpty)
    }

    @Test func aQuestionIsAskedOnceMoreAndAChangeIsNot() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        var times = 0
        server.instead = { _ in
            times += 1
            return times == 1 ? ("", 503) : nil
        }
        #expect(try await library.api.item("a").id == "a")
        #expect(times == 2)
        times = 0
        await #expect(throws: Failure.self) {
            try await library.api.run("POST", ["items", "a", "opened"])
        }
        #expect(times == 1)
    }

    // MARK: After a day offline

    @Test func manyChangesAreSentWithEachThingAsItWasLeft() async throws {
        let server = Server()
        server.subscribe("s")
        for number in 0..<150 { server.publish("e\(number)", in: "s", at: Double(number)) }
        server.save("a")
        let library = server.library()
        await library.sync()
        server.isAway = true
        for number in 0..<150 { try library.make(.readEntry(id: "e\(number)", read: true)) }
        try library.make(.move(item: "a", shelf: .done))
        try library.make(.move(item: "a", shelf: .stacks))
        await library.sync()
        server.isAway = false
        // The first move is answered while the second one waits: the item stays where it was left.
        var between: Shelf?
        server.instead = { asked in
            if asked.path == "/items/a/shelf", asked.body["shelf"] as? String == "stacks" {
                between = library.kept.item("a")?.shelf
            }
            return nil
        }
        let start = ContinuousClock.now
        await library.sync()
        #expect(ContinuousClock.now - start < .seconds(5), "each answer makes only its own again")
        #expect(between == .stacks)
        #expect(library.unsent == 0)
        #expect(library.kept.unread().isEmpty)
        #expect(server.items["a"]?.shelf == .stacks)
    }

    // MARK: What is read

    @Test func aListReadAgainShowsWhatChanged() async throws {
        let server = Server()
        server.save("a", title: "Before")
        let library = server.library()
        await library.sync()
        #expect(library.kept.items(limit: 9).map(\.title) == ["Before"])
        server.save("a", title: "After")
        await library.sync()
        #expect(library.kept.items(limit: 9).map(\.title) == ["After"])
        #expect(library.kept.item("a")?.title == "After")
        try library.kept.clear()
        #expect(library.kept.item("a") == nil)
    }

    @Test func onlyWhatIsMissingIsReadAhead() async throws {
        let server = Server()
        server.save("a", created: 3)
        server.save("b", created: 2)
        server.save("c", .stacks)
        server.subscribe("s")
        server.publish("e", in: "s")
        let library = server.library()
        await library.sync()
        #expect(library.kept.itemsToRead(limit: 9).map(\.item.id) == ["a", "b"])
        #expect(library.kept.entriesToRead(limit: 9).map(\.id) == ["e"])
        await library.refresh()
        try await settles {
            library.kept.itemsToRead(limit: 9).isEmpty && library.kept.entriesToRead(limit: 9).isEmpty
        }
        let asked = server.asked.count(where: { $0.path.hasSuffix("/content") })
        #expect(asked == 3)
        await library.refresh()
        try await Task.sleep(for: .milliseconds(50))
        #expect(server.asked.count(where: { $0.path.hasSuffix("/content") }) == asked)
    }

    @Test func theTextsOpenedLongestAgoMakeRoom() throws {
        let kept = Kept.inMemory()
        let server = Server()
        for number in 0..<(Kept.texts + 2) { server.save("i\(number)") }
        try kept.take(
            SyncPage(
                items: Array(server.items.values),
                texts: server.items.keys.map { SyncText(itemId: $0, updatedAt: 1) }, highlights: [],
                notes: [], collections: [], collectionItems: [], sources: [], entries: [], gone: [], first: true, last: true,
                cursor: "log.1", more: false))
        for number in 0..<Kept.texts {
            try kept.keep(text: Data("{}".utf8), of: "i\(number)", version: 1)
        }
        Thread.sleep(forTimeInterval: 0.01)
        kept.used("i0")
        try kept.keep(text: Data("{}".utf8), of: "i\(Kept.texts)", version: 1)
        #expect(kept.text("i0") != nil)
        #expect((0..<Kept.texts).count { kept.text("i\($0)") == nil } == 1)
    }
}
