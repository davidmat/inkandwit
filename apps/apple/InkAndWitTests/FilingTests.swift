import Foundation
import Testing

@testable import InkAndWit

/// The share sheet after a save, and a share of several things.
struct FilingTests {
    private let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    private let settings = UserDefaults(suiteName: UUID().uuidString)!

    private var waiting: Waiting {
        let waiting = Waiting(folder: folder, settings: settings)
        waiting.member = "ada"
        return waiting
    }

    private func model(_ door: Door) -> ShareModel {
        ShareModel(
            api: API(base: URL(string: "https://api.example")!, transport: door), token: "app.secret",
            isAllowed: true, waiting: waiting)
    }

    private func page(_ name: String) -> Shared { .page(url: "https://example.com/\(name)", html: nil) }

    private func paper() throws -> URL {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appending(path: "A paper.pdf")
        try Data("%PDF".utf8).write(to: file)
        return file
    }

    @Test func severalLinksAreAllSavedAndCounted() async {
        let door = Door()
        let model = model(door)
        await model.save([page("a"), page("b"), page("c")])
        #expect(model.state == .saved("Saved 3 items."))
        #expect(door.asked == ["POST /items", "POST /items", "POST /items"])
        #expect(model.canFile && !model.canNote)
        #expect(model.otherShelf == .reference)
    }

    @Test func whatFailedAmongSeveralIsSaid() async {
        let door = Door()
        let model = model(door)
        await model.save([page("a"), .otherFile])
        #expect(
            model.state
                == .refused(
                    "Saved to Reading. 1 could not be saved. Only PDF and EPUB files can be saved."))
        #expect(model.pause == nil, "it is read before it goes")
    }

    @Test func aFileSharedOfflineIsSavedLater() async throws {
        let door = Door()
        door.isOffline = true
        let model = model(door)
        let paper = try paper()
        await model.save([.file(paper, .pdf)])
        #expect(model.state == .waiting)
        try FileManager.default.removeItem(at: paper)
        door.isOffline = false
        let api = API(base: URL(string: "https://api.example")!, transport: door)
        api.token = "app.secret"
        let sent = await waiting.save(with: api, for: "ada")
        #expect(sent.files == 1)
        #expect(door.asked.last == "POST /uploads")
        #expect(waiting.count(for: "ada") == 0)
    }

    @Test func onePressFilesWhatWasSaved() async {
        let door = Door()
        let first = model(door)
        await first.save(page("a"))
        #expect(first.pause == .seconds(4))
        first.isHeld = true
        #expect(first.pause == nil, "it stays while something is chosen")
        await first.move(to: .reference)
        #expect(first.state == .saved("Moved to Reference."))
        #expect(!first.canFile)
        #expect(first.pause == .seconds(1.5))

        let second = model(door)
        await second.save([page("a"), page("b")])
        await second.readCollections()
        let collection = second.collections?.first
        #expect(collection?.name == "Essays")
        if let collection { await second.add(to: collection) }
        #expect(second.state == .saved("Added to “Essays”."))
        #expect(door.asked.suffix(2) == ["POST /collections/c1/items", "POST /collections/c1/items"])

        let third = model(door)
        await third.save(page("a"))
        await third.note("  ")
        #expect(third.canFile)
        await third.note("Read before Monday")
        #expect(third.state == .saved("Your note was added."))
        #expect(door.asked.last == "POST /notes")
    }

    @Test func whatCouldNotBeFiledStaysSavedAndCanBeTriedAgain() async {
        let door = Door()
        let model = model(door)
        await model.save(page("a"))
        door.isOffline = true
        await model.move(to: .reference)
        #expect(model.state == .saved("Saved to Reading."))
        #expect(model.trouble != nil && model.canFile)
        #expect(model.pause == nil)
        door.isOffline = false
        await model.move(to: .reference)
        #expect(model.trouble == nil)
        #expect(model.state == .saved("Moved to Reference."))
    }

    @Test func aListOfLinksIsSharedWholeAndAMessageByItsFirst() {
        #expect(
            sharedLinks(in: "https://example.com/a\nhttps://example.com/b")
                == ["https://example.com/a", "https://example.com/b"])
        #expect(
            sharedLinks(in: "Look at https://example.com/a, more on https://example.com/b")
                == ["https://example.com/a"])
        #expect(sharedLinks(in: "no link").isEmpty)
    }
}

private final class Door: Transport {
    var asked: [String] = []
    var isOffline = false

    func send(_ request: URLRequest) async throws -> (Data, Int) {
        if isOffline { throw URLError(.notConnectedToInternet) }
        let path = request.url?.path() ?? ""
        asked.append("\(request.httpMethod ?? "GET") \(path)")
        if path == "/collections" {
            return (
                Data(
                    #"{"collections":[{"id":"c1","name":"Essays","notForPublication":false,"createdAt":1,"updatedAt":1,"itemCount":2}],"suggested":[]}"#
                        .utf8), 200
            )
        }
        return (Data(#"{"id":"x","type":"article","status":"queued","shelf":"reading"}"#.utf8), 202)
    }
}
