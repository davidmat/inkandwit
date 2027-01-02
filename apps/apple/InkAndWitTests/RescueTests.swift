import Foundation
import Testing

@testable import InkAndWit

/// A library's file that is damaged, or that the phone does not let be opened (decision 1410).
struct RescueTests {
    private let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    private var file: URL { folder.appending(path: "library.sqlite") }
    private let words = Selection(
        quote: "a sentence", prefix: "", suffix: "", position: Position(start: 4, end: 14))

    /// Writes over the first page of a table or an index, as a write cut short does.
    private func damage(_ names: String...) throws {
        let path = file.path(percentEncoded: false)
        let database = try Database(path: path)
        try database.script("PRAGMA wal_checkpoint(TRUNCATE)")
        let size = try #require(try database.rows("PRAGMA page_size") { $0.whole(0) }.first)
        let handle = try FileHandle(forWritingTo: file)
        defer { try? handle.close() }
        for name in names {
            let page = try #require(
                try database.rows(
                    "SELECT rootpage FROM sqlite_master WHERE name = ?", .text(name)
                ) { $0.whole(0) }.first)
            try handle.seek(toOffset: UInt64((page - 1) * size))
            try handle.write(contentsOf: Data(repeating: 0xA5, count: size))
        }
    }

    private func names() throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))
    }

    /// Leaves a library with a highlight, a note on it and a move that were not sent.
    private func leaveWithWaiting(_ server: Server) async throws {
        server.save("a")
        server.save("b")
        let library = server.library(Kept.open(file))
        await library.sync()
        server.isAway = true
        let model = ItemModel(id: "a", library: library)
        await model.load()
        let highlight = try model.add(words)
        try model.write("Nowhere else", on: highlight)
        try library.make(.move(item: "b", shelf: .done))
        await library.sync()
        #expect(library.unsent == 3)
    }

    @Test func whatWaitsIsTakenOutOfADamagedFileAndSent() async throws {
        let server = Server()
        try await leaveWithWaiting(server)
        try damage("items", "items_created", "highlights", "notes")
        let kept = Kept.open(file)
        #expect(!kept.isHomeless)
        #expect(kept.faults == [.damaged(saved: 4, isAll: true)])
        #expect(kept.me?.id == "ada")
        #expect(kept.waiting().count == 4, "the opening of an item too")
        #expect(!kept.isWhole, "the rest is read again")
        #expect(try names().allSatisfy { $0.hasPrefix("library.sqlite") }, "the damaged one is gone")
        server.isAway = false
        let library = server.library(kept)
        var said: [String] = []
        library.say = { said.append($0) }
        await library.refresh()
        #expect(library.unsent == 0)
        #expect(server.notes.values.map(\.body) == ["Nowhere else"])
        #expect(server.items["b"]?.shelf == .done)
        #expect(kept.items(limit: 9).count == 2)
        #expect(said.isEmpty, "nothing was lost")
    }

    @Test func whatWaitsIsTakenOutWhileTheFileIsStillOpenElsewhere() async throws {
        let server = Server()
        try await leaveWithWaiting(server)
        try damage("items", "items_created")
        let other = try Database(path: file.path(percentEncoded: false))
        #expect(try other.rows("SELECT COUNT(*) FROM queue") { $0.whole(0) } == [4])
        let kept = Kept.open(file)
        #expect(kept.faults == [.damaged(saved: 4, isAll: true)])
        #expect(kept.waiting().count == 4)
        #expect(try names().allSatisfy { $0.hasPrefix("library.sqlite") }, "the damaged one is gone")
        withExtendedLifetime(other) {}
    }

    @Test func aFileDamagedWhileTheAppIsOpenIsMadeAnew() async throws {
        let server = Server()
        server.subscribe("s")
        server.publish("e", in: "s")
        try await leaveWithWaiting(server)
        // Opening the app looks at neither.
        try damage("entries_sort", "sources")
        let kept = Kept.open(file)
        #expect(kept.faults.isEmpty)
        let library = server.library(kept)
        server.isAway = false
        await library.sync()
        #expect(library.failure == nil)
        #expect(kept.faults == [.damaged(saved: 0, isAll: true)], "all was sent before")
        #expect(kept.items(limit: 9).count == 2)
        #expect(kept.entries(.all, limit: 9).map(\.id) == ["e"])
        #expect(server.notes.values.map(\.body) == ["Nowhere else"])
        #expect(library.isWhole)
    }

    @Test func whatCouldNotBeSavedIsSaid() async throws {
        let server = Server()
        try await leaveWithWaiting(server)
        try damage("items", "items_created", "queue")
        let library = server.library(Kept.open(file))
        #expect(library.kept.waiting().isEmpty)
        #expect(library.kept.isSomethingLost)
        var said: [String] = []
        library.say = { said.append($0) }
        await library.refresh()
        await library.refresh()
        #expect(said.count == 1)
        #expect(said.first?.hasPrefix("The library on this \(ThisDevice.name) was damaged") == true)
    }

    @Test func aLibraryThatCannotBeOpenedIsSaidOnceAndComesBack() async throws {
        let server = Server()
        try await leaveWithWaiting(server)
        // Another thing stands where the folder was, so nothing can be read or written there.
        let away = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.moveItem(at: folder, to: away)
        try Data("x".utf8).write(to: folder)

        let library = server.library(Kept.open(file))
        #expect(library.kept.isHomeless)
        #expect(library.kept.faults.count == 1)
        var said: [String] = []
        library.say = { said.append($0) }
        await library.refresh()
        await library.refresh()
        #expect(said.count == 1)
        #expect(said.first?.hasPrefix("This \(ThisDevice.name) could not open the library") == true)
        // The app works meanwhile, and what is done now waits in memory.
        server.isAway = false
        await library.sync()
        #expect(library.kept.items(limit: 9).count == 2)
        server.isAway = true
        try library.make(.move(item: "a", shelf: .stacks))
        await library.sync()

        try FileManager.default.removeItem(at: folder)
        try FileManager.default.moveItem(at: away, to: folder)
        await library.refresh()
        #expect(!library.kept.isHomeless)
        #expect(library.unsent == 4, "those of before, and the one of meanwhile")
        #expect(library.kept.item("a")?.shelf == .stacks)
        #expect(said.count == 1)
        server.isAway = false
        await library.sync()
        #expect(server.notes.values.map(\.body) == ["Nowhere else"])
        #expect(server.items["a"]?.shelf == .stacks)
        #expect(Kept.open(file).items(limit: 9).count == 2, "and it is in the file")
    }

    @Test func signingOutMeanwhileEmptiesTheFileToo() async throws {
        let server = Server()
        try await leaveWithWaiting(server)
        let away = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.moveItem(at: folder, to: away)
        try Data("x".utf8).write(to: folder)
        let kept = Kept.open(file)
        try kept.clear()
        try FileManager.default.removeItem(at: folder)
        try FileManager.default.moveItem(at: away, to: folder)
        #expect(kept.comeBack())
        #expect(kept.me == nil)
        #expect(kept.waiting().isEmpty)
        #expect(kept.items(limit: 9).isEmpty)
        #expect(Kept.open(file).waiting().isEmpty)
    }

    @Test func anEarlierFileIsBroughtInStepWithoutReadingTheLibraryAgain() async throws {
        let server = Server()
        server.save("a")
        server.subscribe("s")
        server.publish("e", in: "s")
        server.publish("f", in: "s")
        server.entries["e"]?.state = .saved
        do {
            let library = server.library(Kept.open(file))
            await library.sync()
            try library.kept.keep(text: Data("{}".utf8), of: "a", version: 1)
        }
        do {
            // The tables as they were in version 2.
            let database = try Database(path: file.path(percentEncoded: false))
            for name in try database.rows(
                "SELECT name FROM sqlite_master WHERE type = 'trigger'", read: { $0.text(0) })
            { try database.script("DROP TRIGGER \(name)") }
            try database.script(
                """
                DROP TABLE untold;
                DROP INDEX entries_saved; ALTER TABLE entries DROP COLUMN saved;
                ALTER TABLE entries DROP COLUMN words;
                DROP INDEX items_type; DROP INDEX items_shelf_type;
                ALTER TABLE items DROP COLUMN type;
                PRAGMA user_version = 2;
                """)
        }
        let kept = Kept.open(file)
        #expect(kept.faults.isEmpty)
        #expect(kept.items(limit: 9).map(\.id) == ["a"])
        #expect(kept.text("a") != nil, "what can be read without a connection still can")
        #expect(kept.entries(.all, saved: true, limit: 9).map(\.id) == ["e"])
        let words = try kept.database.rows("SELECT words FROM entries ORDER BY id") { $0.text(0) }
        #expect(words == ["entry e", "entry f"])
    }
}
