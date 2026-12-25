import Foundation
import Testing

@testable import InkAndWit

struct LibraryTests {
    private func demo() -> API { API(transport: DemoTransport()) }

    @Test func aMoveTakesTheItemOffItsShelfAndUndoBringsItBack() async throws {
        let app = AppModel(api: demo(), store: SessionStore(service: "test"), demo: true)
        let shelf = ShelfModel(.reading)
        await shelf.refresh(app.api)
        let item = try #require(shelf.items.first { $0.status == .ready })
        #expect(await app.move(item, to: .done)?.shelf == .done)
        await shelf.refresh(app.api)
        #expect(!shelf.items.contains { $0.id == item.id })
        let notice = try #require(app.notice)
        await app.undo(notice)
        await shelf.refresh(app.api)
        #expect(shelf.items.contains { $0.id == item.id })
        #expect(app.notice == nil)
    }

    @Test func aListIsReadPageByPageAndKeepsItsLengthWhenReadAgain() async throws {
        let answer = try await demo().items()
        let (first, second) = (answer.items[0], answer.items[1])
        let door = StandIn { request in
            let isSecond = request.url?.query()?.contains("before=next") == true
            let page = ItemList(items: [isSecond ? second : first], next: isSecond ? nil : "next")
            return (String(decoding: try JSONEncoder().encode(page), as: UTF8.self), 200)
        }
        let api = API(base: URL(string: "https://api.example")!, transport: door)
        let shelf = ShelfModel(.all)
        await shelf.refresh(api)
        #expect(shelf.items.map(\.id) == [first.id])
        #expect(shelf.hasMore)
        await shelf.more(api)
        #expect(shelf.items.map(\.id) == [first.id, second.id])
        #expect(!shelf.hasMore)
        await shelf.refresh(api)
        #expect(shelf.items.count == 2)
    }

    @Test func aFailedReadKeepsWhatIsShown() async throws {
        var fails = false
        let good = try await demo().items()
        let door = StandIn { _ in
            if fails { throw URLError(.notConnectedToInternet) }
            return (String(decoding: try JSONEncoder().encode(good), as: UTF8.self), 200)
        }
        let api = API(base: URL(string: "https://api.example")!, transport: door)
        let shelf = ShelfModel(.all)
        await shelf.refresh(api)
        fails = true
        await shelf.refresh(api)
        #expect(shelf.items.count == good.items.count)
        #expect(shelf.failure == .unreachable)
    }

    @Test func aHighlightAndItsNoteAreRemovedTogether() async throws {
        let model = ItemModel(id: "a1", api: demo())
        await model.load()
        #expect(model.content != nil)
        let noted = try #require(model.highlights.first { model.note(on: $0.id) != nil })
        #expect(model.shown.first { $0.id == noted.id }?.hasNote == true)
        try await model.remove(noted)
        #expect(!model.shown.contains { $0.id == noted.id })
        #expect(model.note(on: noted.id) == nil)
    }
}
