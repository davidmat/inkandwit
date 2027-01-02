import Foundation
import Testing

@testable import InkAndWit

/// What the app leaves for its widgets, and what the control saves (#730).
@MainActor
struct GlanceTests {
    private let file = GlanceFile(
        url: FileManager.default.temporaryDirectory.appending(path: "glance-\(UUID()).json"))

    private final class Drawn { var times = 0 }

    private func card(_ id: String, _ state: String = "new") -> String {
        """
        {"id":"\(id)","kind":"observation","body":"Card \(id)","state":"\(state)","refs":[],\
        "actions":[],"createdAt":1,"updatedAt":1}
        """
    }

    private func app(_ server: Server, _ glances: Glances) -> (AppModel, SessionStore) {
        let store = SessionStore(service: "test.\(UUID())")
        #expect(store.write("app.secret"))
        let app = AppModel(
            api: API(base: URL(string: "https://api.example")!, transport: server), store: store,
            waiting: nil, kept: Kept.inMemory(), permission: .given(), glances: glances)
        return (app, store)
    }

    @Test func theWidgetsFollowTheLibraryAndAreEmptiedAtSigningOut() async throws {
        let server = Server()
        for number in 1...4 { server.save("\(number)", created: Double(number)) }
        server.save("filed", .reference)
        let drawn = Drawn()
        let (app, store) = app(server, Glances(file: file) { drawn.times += 1 })
        defer { store.delete() }
        #expect(file.read() == nil)
        await app.refresh()
        let first = try #require(file.read())
        #expect(first.next.count == 3)
        #expect(first.next.first?.title == "Item 4")
        #expect(first.next.first?.line == "example.com")
        #expect(first.unread == 4)
        #expect(first.card == nil)
        #expect(drawn.times == 1)

        await app.refresh()
        #expect(drawn.times == 1, "iOS gives a widget so many drawings a day: none for nothing new")

        app.move(try #require(app.library.kept.item("4")), to: .done)
        await app.finish()
        #expect(file.read()?.unread == 3)
        #expect(file.read()?.next.first?.id == "3")
        #expect(drawn.times == 2)

        await app.signOut()
        #expect(file.read() == nil)
        #expect(!FileManager.default.fileExists(atPath: file.url.path()))
        #expect(drawn.times == 3)
    }

    @Test func aTextThatTakesAMinuteOrIsPlayedSaysNothingOfIt() async {
        func text(_ words: Int) -> Data {
            let said = Array(repeating: "word", count: words).joined(separator: " ")
            return Data(
                """
                {"blocks":[{"type":"paragraph","content":[{"type":"text","text":"\(said)"}]},\
                {"type":"video","transcript":[{"type":"paragraph","content":[{"type":"text",\
                "text":"\(said) \(said) \(said)"}]}]}]}
                """.utf8)
        }
        #expect(await Glances.minutes(text(200)) == nil)
        #expect(await Glances.minutes(text(239)) == 2)
        #expect(await Glances.minutes(text(2380)) == 10, "what is folded under a player is not read")
        #expect(await Glances.minutes(Data()) == nil)
    }

    @Test func whatWasCopiedIsSavedWhenItHoldsALink() {
        #expect(AppModel.copied("https://example.com/a")?.absoluteString == "https://example.com/a")
        #expect(
            AppModel.copied("Read this: https://example.com/b, then tell me")?.absoluteString
                == "https://example.com/b")
        #expect(AppModel.copied("no link here") == nil)
        #expect(AppModel.copied("") == nil)
    }

    @Test func aWidgetOpensWhatItShows() {
        let bell = Doorbell()
        bell.open(GlanceLink.text("a"))
        #expect(bell.place != nil)
        bell.open(GlanceLink.bulletin)
        #expect(bell.way == .bulletin)
        bell.open(GlanceLink.reading)
        #expect(bell.way == .next)
    }
}
