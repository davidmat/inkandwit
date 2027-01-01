import Foundation
import Testing

@testable import InkAndWit

struct LibraryTests {
    private func demo() -> Library {
        let library = Library(api: API(transport: DemoTransport()), kept: Kept.inMemory())
        library.api.token = "demo"
        return library
    }

    @Test func aMoveTakesTheItemOffItsShelfAndUndoBringsItBack() async throws {
        let app = AppModel(
            api: API(transport: DemoTransport()), store: SessionStore(service: "test"), demo: true,
            kept: Kept.inMemory())
        await app.library.refresh()
        let shelf = ShelfModel(.reading)
        shelf.read(app.library.kept)
        #expect(!shelf.upNext.isEmpty)
        let item = try #require(shelf.items.first { $0.status == .ready })
        #expect(app.move(item, to: .done)?.shelf == .done)
        shelf.read(app.library.kept)
        #expect(!shelf.items.contains { $0.id == item.id })
        let notice = try #require(app.notice)
        app.undo(notice)
        shelf.read(app.library.kept)
        #expect(shelf.items.contains { $0.id == item.id })
        #expect(app.notice == nil)

        #expect(app.delete(item))
        shelf.read(app.library.kept)
        #expect(!shelf.items.contains { $0.id == item.id })
        await app.library.sync()
        app.undo(try #require(app.notice))
        await app.library.sync()
        #expect(app.library.kept.item(item.id) != nil)
        #expect(app.library.unsent == 0)
    }

    @Test func aLibraryWhoseLastItemWasDeletedIsNoNewMembers() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        #expect(library.kept.isNew)
        await library.sync()
        try library.make(.delete(item: "a"))
        await library.sync()
        #expect(library.kept.isEmpty)
        #expect(!library.kept.isNew)
    }

    @Test func aListGrowsAsItIsScrolledAndKeepsItsLengthWhenReadAgain() async throws {
        let server = Server()
        for number in 0..<(ShelfModel.page + 10) {
            server.save("i\(number)", created: Double(number))
        }
        let library = server.library()
        await library.sync()
        let shelf = ShelfModel(.all)
        shelf.read(library.kept)
        #expect(shelf.items.count == ShelfModel.page)
        #expect(shelf.items.first?.id == "i\(ShelfModel.page + 9)", "the newest first")
        #expect(shelf.hasMore)
        shelf.more(library.kept)
        #expect(shelf.items.count == ShelfModel.page + 10)
        #expect(!shelf.hasMore)
        shelf.read(library.kept)
        #expect(shelf.items.count == ShelfModel.page + 10)
    }

    @Test func aListIsHeldToOneKindAndTurnedAround() async throws {
        let server = Server()
        for number in 0..<(ShelfModel.page * 2) {
            server.save("i\(number)", created: Double(number))
            if number % 2 == 0 { server.items["i\(number)"]?.type = .video }
        }
        let library = server.library()
        await library.sync()
        let shelf = ShelfModel(.reading)
        shelf.read(library.kept)
        #expect(!shelf.isArranged)
        shelf.more(library.kept)
        shelf.arrange(type: .video, oldestFirst: true, library.kept)
        #expect(shelf.items.map(\.id) == (0..<ShelfModel.page).map { "i\($0 * 2)" })
        #expect(!shelf.hasMore)
        #expect(shelf.arrangement == "Filtered by: Videos · Oldest first")
        // The next one is the next of this list, not of all of Reading.
        var order = Order()
        order.take(shelf.texts)
        #expect(order.neighbours(of: "i2").after?.id == "i4")
        shelf.arrange(type: .pdf, oldestFirst: false, library.kept)
        #expect(shelf.items.isEmpty)
        #expect(!shelf.isNew)
        shelf.arrange(type: nil, oldestFirst: false, library.kept)
        #expect(shelf.items.first?.id == "i\(ShelfModel.page * 2 - 1)")
    }

    @Test func anItemWithoutATitleIsNamedInWords() {
        #expect(addressInWords("https://x.com/mira_writes/status/2117866?s=12") == "Post by @mira_writes")
        #expect(addressInWords("https://x.com/i/status/2117866") == "x.com/i/status/2117866")
        #expect(
            addressInWords("https://www.example.org/essays/slow/?utm_source=a")
                == "example.org/essays/slow")
        #expect(addressInWords("https://example.org/") == "example.org")
    }

    @Test func anItemThatIsDoneKeepsItsPlaceInTheOrderItIsReadIn() async throws {
        let server = Server()
        for number in 0..<(ShelfModel.page + 2) { server.save("i\(number)", created: Double(number)) }
        let library = server.library()
        await library.sync()
        let shelf = ShelfModel(.reading)
        shelf.read(library.kept)
        var order = Order()
        order.take(shelf.texts)
        let (second, third) = (shelf.items[1].id, shelf.items[2].id)
        try library.make(.move(item: second, shelf: .done))
        shelf.read(library.kept)
        #expect(!shelf.items.contains { $0.id == second })
        order.take(shelf.texts)
        #expect(order.neighbours(of: second).after?.id == third)
        #expect(order.neighbours(of: third).before?.id == second)
        shelf.more(library.kept)
        order.take(shelf.texts)
        #expect(order.texts.map(\.id) == (0..<(ShelfModel.page + 2)).reversed().map { "i\($0)" })
    }

    @Test func aFailedItemGivesItsReason() throws {
        let server = Server()
        server.save("i1")
        var item = try #require(server.items["i1"])
        item.status = .failed
        item.error = "The page answered 403 and the extension sent no copy."
        #expect(item.meta(showsShelf: false) == "Couldn't read this page")
        #expect(item.whyFailed == "Couldn't read this page. The site did not let the library read it.")
        #expect(pageWords("The page answered 404") == "The page is no longer there.")
        #expect(pageWords("the page answered 503") == "The site had a fault of its own.")
        #expect(pageWords("the feed answered 404") == "The feed is no longer there.")
        #expect(pageWords("The page took too long") == "The page took too long")
        item.error = nil
        #expect(item.whyFailed == "Couldn't read this page.")
    }

    @Test func aHighlightAndItsNoteAreRemovedTogether() async throws {
        let library = demo()
        await library.sync()
        let model = ItemModel(id: "a1", library: library)
        await model.load()
        #expect(model.content != nil)
        let noted = try #require(model.highlights.first { model.note(on: $0.id) != nil })
        #expect(model.shown.first { $0.id == noted.id }?.hasNote == true)
        try model.remove(noted)
        #expect(!model.shown.contains { $0.id == noted.id })
        #expect(model.note(on: noted.id) == nil)
    }
}
