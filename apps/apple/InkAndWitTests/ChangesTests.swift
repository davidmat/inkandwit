import Foundation
import Testing

@testable import InkAndWit

/// The log of what was changed for the member.
struct ChangesTests {
    private func text(_ value: some Encodable) throws -> String {
        String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
    }

    private func signedIn(_ server: Server) throws -> Library {
        let library = server.library()
        try library.belong(to: Me(id: "ada", name: "Ada", admin: false))
        return library
    }

    private func change(
        _ id: String, _ action: String = "revise_page", _ type: String = "page",
        _ target: String = "p", said: String? = nil, role: ActivityRole = .librarian,
        origin: ActivityOrigin? = nil, at time: Double = 1000
    ) -> Activity {
        Activity(
            id: id, role: role, origin: origin, action: action, targetType: type, targetId: target,
            summary: said ?? "Change \(id)", reason: "Because", undoneAt: nil, createdAt: time)
    }

    @Test func theLogIsReadByDayAndFoldsWhatIsAlike() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let day = 24.0 * 3_600_000
        let revised = ["Tools", "Memory", "Planning"].enumerated().map { n, part in
            change("r\(n)", said: "Revised “Agent scaffolding” (\(part))", at: 3 * day - Double(n + 2))
        }
        let log =
            [change("a", "archive_item", "item", "i", at: 3 * day - 1), revised[0]]
            + [change("b", "revise_page", "page", "q", said: "Revised “AI agents”", at: 3 * day - 2.5)] + revised.dropFirst()
            + [change("old", at: 2 * day - 1), change("older", at: 2 * day - 2)]
        let days = changeDays(log, calendar: calendar)
        #expect(days.map { $0.id.timeIntervalSince1970 * 1000 } == [2 * day, day])
        #expect(
            days[0].groups.map(\.words)
                == ["Change a", "Revised “Agent scaffolding”", "Revised “AI agents”"])
        #expect(days[0].groups[1].changes.map(\.id) == ["r0", "r1", "r2"])
        #expect(days[1].groups.map(\.id) == ["old", "older"], "two of a kind are two rows")
    }

    @Test func whatLinesShareIsCutAtAWholeWord() {
        #expect(inCommon(["Tagged “a b”", "Tagged “a c”"]) == "Tagged “a b”", "a name is not cut")
        #expect(inCommon(["Filed one note", "Filed one nut"]) == "Filed one")
        #expect(inCommon(["Saved “x”", "Archived “x”"]) == "Saved “x”")
        #expect(inCommon(["Saved “x”", "Saved “x”"]) == "Saved “x”")
    }

    @Test func aChangeSaysWhoMadeIt() {
        #expect(change("a").actor == "Librarian")
        #expect(change("a", role: .publicist).actor == "Publicist")
        #expect(change("a", role: .owner).actor == "You")
        let origin = ActivityOrigin(via: "mcp", clientId: "c", clientName: "Claude")
        #expect(change("a", role: .assistant, origin: origin).actor == "Claude (connected assistant)")
        #expect(!change("a", "withdraw_sources").canBeUndone)
    }

    @Test func aChangeIsTakenBackAndTheLogIsKept() async throws {
        let server = Server()
        server.save("i", .stacks)
        let first = try text(
            ActivityList(activities: [change("a", "archive_item", "item", "i", at: 3), change("b", at: 2)], next: "b"))
        let rest = try text(ActivityList(activities: [change("c", at: 1)], next: nil))
        var undone = change("a", "archive_item", "item", "i", at: 3)
        undone.undoneAt = 5
        let answer = try text(undone)
        server.instead = { asked in
            if asked.path == "/activity" { return (asked.query.contains("before=b") ? rest : first, 200) }
            guard asked.path == "/activity/a/undo" else { return nil }
            server.save("i", .reading)
            return (answer, 200)
        }
        let library = try signedIn(server)
        await library.sync()
        let log = ChangesModel(library: library)
        #expect(log.changes == nil)
        await log.load()
        #expect(log.hasMore)
        #expect(await log.find("c"), "it is further back")
        await log.load()
        #expect(log.changes?.map(\.id) == ["a", "b", "c"], "what was read further back stays")
        #expect(!log.hasMore)

        #expect(library.kept.item("i")?.shelf == .stacks)
        try await log.undo(try #require(log.changes?[0]))
        #expect(log.changes?[0].undoneAt == 5)
        #expect(library.kept.item("i")?.shelf == .reading)

        server.isAway = true
        let later = ChangesModel(library: library)
        #expect(later.changes?.map(\.id) == ["a", "b"])
        #expect(later.changes?[0].undoneAt == 5, "what was undone stays undone without a connection")
        await later.load()
        #expect(later.failure?.isOffline == true)
        await #expect(throws: Failure.self) { try await later.undo(change("b")) }
        await later.show(.library, by: nil)
        #expect(later.changes?.map(\.id) == ["a"], "a choice is made among what is kept")
        #expect(await later.find("c") == false)
    }

    @Test func aChangeOpensWhatItWasMadeTo() async throws {
        let server = Server()
        server.save("i")
        let library = try signedIn(server)
        await library.sync()
        let kept = library.kept
        #expect(change("a", "tag", "item", "i").place(in: kept) == .item("i"))
        #expect(change("a", "tag", "item", "gone").place(in: kept) == nil)
        #expect(change("a").place(in: kept) == .page("p"))
        #expect(change("a", "pitch", "pitch", "x").place(in: kept) == nil)
        #expect(CardRef(type: "activity", id: "z", label: "A change").place(in: kept) == .changes(at: "z"))
    }
}
