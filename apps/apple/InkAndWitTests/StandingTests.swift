import Foundation
import Testing

@testable import InkAndWit

/// What is open when the app starts again after iOS ended it (decision 1400).
struct StandingTests {
    private func library(_ server: Server) async -> Library {
        let library = server.library()
        await library.sync()
        return library
    }

    /// The next opening, on the same library.
    private func again(_ kept: Kept) -> Standing {
        let next = Standing()
        next.bringBack(from: kept)
        return next
    }

    @Test func theTabAndWhatWasOpenComeBack() async {
        let server = Server()
        server.save("a")
        server.subscribe("s")
        server.publish("e", in: "s")
        let kept = await library(server).kept
        let standing = Standing()
        standing[.reading] = [.item("a", at: "h1")]
        standing.go(to: .periodicals, [.entry("e")])
        standing.keep(librarian: "chat", in: kept)
        let next = again(kept)
        #expect(next.tab == .periodicals)
        #expect(next[.periodicals] == [.entry("e")])
        // At the place it was left, not at the highlight it was opened for.
        #expect(next[.reading] == [.item("a")])
        #expect(next.librarian == "chat")
    }

    @Test func theTextComesBackThatWasReadLast() async {
        let server = Server()
        for id in ["a", "b", "c"] { server.save(id) }
        let kept = await library(server).kept
        let standing = Standing()
        standing[.reading] = [.item("a")]
        standing.step(from: "a", to: "b")
        standing.step(from: "a", to: "c")
        standing.keep(librarian: nil, in: kept)
        #expect(again(kept)[.reading] == [.item("c")])
        // The reader was left: opened from the list again, it is the first text that is open.
        standing[.reading] = []
        standing[.reading] = [.item("a")]
        standing.keep(librarian: nil, in: kept)
        #expect(again(kept)[.reading] == [.item("a")])
    }

    @Test func whatLeftTheLibraryGivesItsList() async throws {
        let server = Server()
        server.save("a")
        server.save("b")
        let library = await library(server)
        let standing = Standing()
        standing[.reading] = [.item("a")]
        standing[.reference] = [.item("b")]
        standing.keep(librarian: nil, in: library.kept)
        // Deleted elsewhere, which the phone hears of only after it opened.
        let next = again(library.kept)
        try library.make(.delete(item: "a"))
        next.check(in: library.kept)
        #expect(next[.reading].isEmpty)
        #expect(next[.reference] == [.item("b")])
        // And known already, it is not opened at all.
        #expect(again(library.kept)[.reading].isEmpty)
    }

    @Test func whoWentOnMeanwhileIsLeftThere() async throws {
        let server = Server()
        server.save("a")
        let library = await library(server)
        let standing = Standing()
        standing[.reading] = [.item("a")]
        standing.keep(librarian: nil, in: library.kept)
        let next = again(library.kept)
        next[.reading] = [.item("a"), .page("p")]
        try library.make(.delete(item: "a"))
        next.check(in: library.kept)
        #expect(next[.reading] == [.item("a"), .page("p")])
    }

    @Test func itIsKeptForOneOpeningAndOneMember() async {
        let server = Server()
        server.save("a")
        let library = await library(server)
        let standing = Standing()
        standing.go(to: .search, [.item("a")])
        standing.keep(librarian: nil, in: library.kept)
        // While the app is open nothing is kept: should it end by a fault, it begins at the start.
        standing.forget(in: library.kept)
        #expect(again(library.kept).tab == .reading)
        standing.keep(librarian: nil, in: library.kept)
        library.leave(withChanges: false)
        #expect(again(library.kept).tab == .reading)
        let nobodys = Kept.inMemory()
        standing.keep(librarian: nil, in: nobodys)
        #expect(again(nobodys).tab == .reading, "nobody is signed in to keep it for")
    }

    @Test func aWayInEmptiesWhatWasOpenThere() {
        let standing = Standing()
        standing[.librarian] = [.page("p")]
        standing[.reading] = [.item("a")]
        standing.go(to: .librarian)
        #expect(standing.tab == .librarian)
        #expect(standing[.librarian].isEmpty)
        #expect(standing[.reading] == [.item("a")])
        standing.goHome()
        #expect(standing.tab == .reading)
        #expect(standing[.reading].isEmpty)
        #expect(standing.home == 1)
    }

    /// Beside a list, what is opened takes the place of what was open, and the list shows which it is.
    @Test func whatIsOpenBesideAListIsTheOneThatIsRead() {
        let standing = Standing()
        standing.open(.item("a"), on: .reading)
        #expect(standing.shown(on: .reading) == "a")
        standing.step(from: "a", to: "b")
        #expect(standing.shown(on: .reading) == "b")
        // The text it stepped away from is opened anew, not the one it stepped to.
        let before = standing.opened
        standing.open(.item("a"), on: .reading)
        #expect(standing.shown(on: .reading) == "a")
        #expect(standing.opened == before + 1)
        standing[.reading].append(.page("p"))
        standing.open(.item("c"), on: .reading)
        #expect(standing[.reading] == [.item("c")])
        #expect(standing.shown(on: .reference) == nil)
    }
}
