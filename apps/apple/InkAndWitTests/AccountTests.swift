import Foundation
import Testing

@testable import InkAndWit

/// The member's invitations, the Librarian's runs and what is kept on the phone.
struct AccountTests {
    private func invites(_ left: Int, _ sent: [(String, MyInviteState)]) -> (String, Int) {
        let list = MyInvites(
            invites: sent.map {
                MyInvite(
                    id: $0.0, email: "\($0.0)@example.test", createdAt: 1,
                    expiresAt: milliseconds() + 1000, state: $0.1)
            }, left: left)
        return (String(decoding: (try? JSONEncoder().encode(list)) ?? Data(), as: UTF8.self), 200)
    }

    @Test func anInvitationIsSentAndWithdrawn() async throws {
        let server = Server()
        server.instead = { asked in
            switch (asked.method, asked.path) {
            case ("GET", "/invites"): self.invites(1, [])
            case ("POST", "/invites"): self.invites(0, [("sam", .open)])
            case ("DELETE", "/invites/sam"): self.invites(1, [("sam", .withdrawn)])
            default: nil
            }
        }
        let library = server.library()
        let model = InvitationsModel(library: library)
        await model.load()
        #expect(model.mine?.leftWords == "You have 1 invitation left.")
        #expect(!model.canSend)
        model.typed = " sam@example.test "
        #expect(await model.send() == "sam@example.test")
        #expect(server.changes.last?.body["email"] as? String == "sam@example.test")
        #expect(model.typed.isEmpty)
        #expect(model.mine?.leftWords == "You have no invitations left.")
        let sent = try #require(model.mine?.invites.first)
        #expect(sent.words().hasPrefix("Open until "))
        #expect(sent.words(now: sent.expiresAt + 1) == "Expired, and back with you")
        #expect(await model.withdraw(sent))
        #expect(model.mine?.invites.first?.words() == "Withdrawn, and back with you")
        #expect(InvitationsModel(library: library).mine == model.mine, "it is there without a connection")
    }

    @Test func withoutAConnectionTheAddressStays() async {
        let server = Server()
        server.instead = { $0.path == "/invites" ? self.invites(2, [("jo", .used)]) : nil }
        let library = server.library()
        await InvitationsModel(library: library).load()
        server.isAway = true
        let model = InvitationsModel(library: library)
        await model.load()
        #expect(model.mine?.invites.first?.words() == "Joined")
        model.typed = "sam@example.test"
        #expect(await model.send() == nil)
        #expect(model.typed == "sam@example.test")
        #expect(model.refusal?.contains("needs a connection") == true)
    }

    @Test func aRunSaysWhatItDid() {
        var run = LibrarianRun(
            id: "r", kind: "compile", status: "done", model: nil, startedAt: 1, finishedAt: 2,
            items: 1, revisions: 1, pages: 1, sentences: 3, support: 0.914, unsupported: 0,
            churn: nil, contradictions: 0)
        #expect(run.name == "Pages written")
        #expect(run.ending == nil)
        #expect(run.details == "1 revision · 91% supported")
        run.kind = "newer"
        run.status = "failed"
        run.revisions = 0
        run.support = nil
        #expect(run.name == "Newer")
        #expect(run.ending == "Failed")
        #expect(run.details == nil)
    }

    /// Only what the API gives again goes: the library and what waits to be sent stay.
    @Test func whatIsKeptGoesAndWhatWaitsStays() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        await library.sync()
        #expect(library.room().isEmpty)
        _ = try await library.text("a")
        _ = try await library.pdf("a")
        let page = ["text": "A page that was opened"]
        try library.kept.keep(page, as: "page:p")
        try library.kept.keep(["log"], as: "activity")
        let pictures = library.files.pictures
        #expect(pictures.keep(Data("a picture".utf8), "https://a.example/one", of: "a", turn: pictures.turn))
        let before = library.room()
        #expect(before.texts.count == 1 && before.texts.bytes > 0)
        #expect(before.files.count == 1 && before.files.bytes > 0)
        #expect(before.pages.count == 1 && before.pages.bytes > 0)
        #expect(before.pictures == KeptRoom.Part(count: 1, bytes: 9))

        server.isAway = true
        try library.make(.move(item: "a", shelf: .stacks))
        let waiting = library.kept.waiting().map(\.key)
        #expect(waiting.count == 1)
        try await library.letGoOfWhatIsKept()
        #expect(library.room().isEmpty)
        #expect(library.kept.waiting().map(\.key) == waiting)
        #expect(library.kept.item("a")?.shelf == .stacks)
        #expect(library.kept.last("activity", as: [String].self) == ["log"])

        server.isAway = false
        await library.sync()
        #expect(!library.hasWaiting && server.items["a"]?.shelf == .stacks)
        _ = try await library.text("a")
        #expect(library.room().texts.count == 1, "a text is kept again once it was opened")
    }
}
