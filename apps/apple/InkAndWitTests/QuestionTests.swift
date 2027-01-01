import Foundation
import Testing

@testable import InkAndWit

/// A question that was asked of Siri or in a shortcut, once Chat has it (decision 1404).
struct QuestionTests {
    private func message(_ id: String, _ author: ChatAuthor, _ body: String) -> ChatMessage {
        ChatMessage(
            id: id, author: author, authorName: nil, body: body, outside: nil, citations: [],
            steps: [], status: .done, replyTo: nil, subject: nil, cards: [], pageId: nil,
            createdAt: Date.now.timeIntervalSince1970 * 1000)
    }

    private func text(_ value: some Encodable) throws -> String {
        String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
    }

    /// A conversation of one message, which answers all it is asked.
    private func chat(_ server: Server) throws -> ChatModel {
        let before = try text(
            ChatHistory(messages: [message("m0", .owner, "Before")], keepDays: 7))
        let sent = try text(
            ChatSent(
                message: message("m1", .owner, "Which trees?"),
                answer: message("m2", .librarian, "Limes.")))
        server.instead = { asked in
            guard asked.path == "/chat" else { return nil }
            return asked.method == "POST" ? (sent, 201) : (before, 200)
        }
        let library = server.library()
        try library.belong(to: Me(id: "ada", name: "Ada", admin: false))
        return ChatModel(library: library)
    }

    private func questions(_ server: Server) -> [String] {
        server.changes.compactMap { $0.body["body"] as? String }
    }

    @Test func itIsAskedInTheConversationAndLeavesWhatWasHalfTyped() async throws {
        let server = Server()
        let chat = try chat(server)
        chat.draft = "Half a thought"
        await chat.ask("  Which trees? ")
        #expect(questions(server) == ["Which trees?"])
        #expect(chat.messages?.map(\.id) == ["m0", "m1", "m2"], "after what was said before")
        #expect(chat.draft == "Half a thought")
    }

    @Test func withoutAConnectionItStandsInTheFieldAndSaysWhy() async throws {
        let server = Server()
        let chat = try chat(server)
        await chat.load()
        chat.draft = "Half a thought"
        server.isAway = true
        await chat.ask("Which trees?")
        #expect(questions(server).isEmpty)
        #expect(chat.draft == "Which trees?\nHalf a thought")
        #expect(chat.failure?.isOffline == true)
        #expect(chat.messages?.map(\.id) == ["m0"])
        server.isAway = false
        await chat.send()
        #expect(questions(server) == ["Which trees?\nHalf a thought"])
    }

    @Test func oneThatIsTooLongIsNotCutShort() async throws {
        let server = Server()
        let chat = try chat(server)
        let question = String(repeating: "a", count: ChatModel.longest + 1)
        await chat.ask(question)
        #expect(questions(server).isEmpty)
        #expect(chat.draft == question)
        #expect(chat.failure != nil)
    }
}
