import Foundation
import Testing

@testable import InkAndWit

struct LibrarianTests {
    private func card(
        _ id: String, _ state: CardState = .new, _ kind: CardKind = .insight,
        refs: [CardRef] = []
    ) -> Card {
        Card(
            id: id, kind: kind, origin: .automatic, state: state, body: "Card \(id)", refs: refs,
            actions: [CardAction(key: "noted", label: "Noted")], lines: [], acquisition: nil,
            answer: nil, chatMessageId: nil, actedWith: state == .acted ? "noted" : nil, actedAt: nil,
            createdAt: 1, updatedAt: 1)
    }

    private func message(
        _ id: String, _ author: ChatAuthor, _ body: String, _ status: ChatStatus = .done,
        cards: [Card] = []
    ) -> ChatMessage {
        ChatMessage(
            id: id, author: author, authorName: nil, body: body, outside: nil, citations: [],
            steps: [], status: status, replyTo: nil, subject: nil, cards: cards, pageId: nil,
            createdAt: Date.now.timeIntervalSince1970 * 1000)
    }

    private func text(_ value: some Encodable) throws -> String {
        String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
    }

    private func eventually(_ holds: () -> Bool) async throws {
        for _ in 0..<200 where !holds() { try await Task.sleep(for: .milliseconds(20)) }
        #expect(holds())
    }

    private func signedIn(_ server: Server) async throws -> Library {
        let library = server.library()
        try library.belong(to: Me(id: "ada", name: "Ada", admin: false))
        return library
    }

    // MARK: The Bulletin

    @Test func theBoardIsKeptAndItsNewCardsAreToldAsSeenOnce() async throws {
        let server = Server()
        let first = try text(
            CardList(cards: [card("a"), card("b", .seen), card("c", .new, .changes)], next: "b"))
        let rest = try text(CardList(cards: [card("b", .seen), card("d")], next: nil))
        server.instead = { asked in
            guard asked.path == "/bulletin" else {
                return asked.path == "/cards/seen" ? ("", 204) : nil
            }
            return (asked.query.contains("before=b") ? rest : first, 200)
        }
        let library = try await signedIn(server)
        let board = BulletinModel(library: library)
        await board.load()
        #expect(board.cards?.map(\.id) == ["a", "b"], "a day's changes are no card here")
        #expect(board.fresh == 1)
        await board.more()
        #expect(board.cards?.map(\.id) == ["a", "b", "d"])
        #expect(!board.hasMore)

        board.saw(try #require(board.cards?[0]))
        board.saw(try #require(board.cards?[0]))
        board.saw(try #require(board.cards?[2]))
        #expect(board.fresh == 0)
        #expect(board.cards?[0].state == .new, "the board stays as it was drawn")
        try await eventually { server.changes.count == 1 }
        #expect((server.changes[0].body["ids"] as? [String])?.sorted() == ["a", "d"])

        server.isAway = true
        let later = BulletinModel(library: library)
        #expect(later.cards?.map(\.id) == ["a", "b"], "there without a connection")
        await later.load()
        #expect(later.failure?.isOffline == true)
        #expect(later.cards?.count == 2)
    }

    @Test func theRestOfTheBoardIsAskedForAgain() async throws {
        let server = Server()
        let first = try text(CardList(cards: [card("a")], next: "a"))
        let rest = try text(CardList(cards: [card("b")], next: nil))
        server.instead = { asked in
            asked.path == "/bulletin" ? (asked.query.contains("before=a") ? rest : first, 200) : nil
        }
        let board = BulletinModel(library: try await signedIn(server))
        await board.load()
        server.isAway = true
        await board.more()
        #expect(board.isCutShort)
        #expect(!board.hasMore)
        server.isAway = false
        board.again()
        #expect(board.hasMore)
        await board.more()
        #expect(!board.isCutShort)
        #expect(board.cards?.map(\.id) == ["a", "b"])
    }

    @Test func aCardThatIsActedOnIsDoneInChatToo() async throws {
        let server = Server()
        let acted = try text(CardActed(card: card("a", .acted), itemId: "x", sourceId: nil))
        let board = try text(CardList(cards: [card("a")], next: nil))
        let chat = try text(
            ChatHistory(messages: [message("m", .librarian, "Look", cards: [card("a")])], keepDays: 7))
        server.instead = { asked in
            switch asked.path {
            case "/bulletin": (board, 200)
            case "/chat": (chat, 200)
            case "/cards/a/act": (acted, 200)
            default: nil
            }
        }
        let librarian = LibrarianModel(library: try await signedIn(server))
        await librarian.bulletin.load()
        await librarian.chat.load()
        let made = try await librarian.act(on: card("a"), "noted")
        #expect(made == "x")
        #expect(librarian.bulletin.cards?.first?.outcome?.words == "Noted")
        #expect(librarian.chat.messages?.first?.cards.first?.state == .acted)
        librarian.discuss(card("a"))
        #expect(librarian.place == .chat)
        #expect(librarian.chat.subject?.id == "a")
    }

    // MARK: Chat

    @Test func anAnswerIsShownAsItIsWrittenAndKept() async throws {
        let server = Server()
        let said = message("q", .owner, "Why?")
        let sent = ChatSent(message: said, answer: message("m", .librarian, "", .pending))
        let whole = message("m", .librarian, "Because.")
        server.instead = { asked in
            guard asked.path == "/chat" else { return nil }
            if asked.method == "POST" { return ((try? self.text(sent)) ?? "", 202) }
            return ((try? self.text(ChatHistory(messages: [], keepDays: 7))) ?? "", 200)
        }
        server.streamed = [
            ": hello", "data: \(try text(message("m", .librarian, "Bec", .answering)))",
            "data: \(try text(whole))",
        ]
        let library = try await signedIn(server)
        let chat = ChatModel(library: library)
        await chat.load()
        chat.draft = "  Why? "
        await chat.send()
        #expect(chat.draft.isEmpty)
        #expect(server.changes.first?.body["body"] as? String == "Why?")
        try await eventually { chat.messages?.last?.body == "Because." }
        try await eventually { ChatModel(library: library).messages?.last?.isFinished == true }
    }

    @Test func aStreamThatEndsEarlyIsReadAgain() async throws {
        let server = Server()
        let begun = message("m", .librarian, "Bec", .answering)
        let whole = message("m", .librarian, "Because.")
        var reads = 0
        server.streamed = ["data: \(try text(begun))"]
        server.instead = { asked in
            guard asked.path == "/chat" else { return nil }
            reads += 1
            let history = ChatHistory(messages: [reads == 1 ? begun : whole], keepDays: 7)
            return ((try? self.text(history)) ?? "", 200)
        }
        let chat = ChatModel(library: try await signedIn(server))
        await chat.load()
        try await eventually { chat.messages?.last?.body == "Because." }
    }

    @Test func whatWasTypedStaysWhenItCannotBeSent() async throws {
        let server = Server()
        let library = try await signedIn(server)
        let chat = ChatModel(library: library)
        server.isAway = true
        chat.draft = "Why?"
        await chat.send()
        #expect(chat.draft == "Why?")
        #expect(chat.failure?.isOffline == true)
        chat.keepDraft()
        #expect(ChatModel(library: library).draft == "Why?")

        library.leave(withChanges: true)
        // The screen goes away after the library did, and must leave nothing for the next member.
        chat.keepDraft()
        #expect(ChatModel(library: library).draft.isEmpty)
    }

    @Test func aMessageIsInTheConversationWhileItIsSent() async throws {
        let server = Server()
        let sent = try text(
            ChatSent(message: message("q", .owner, "Why?"), answer: message("m", .librarian, "Because.")))
        let library = try await signedIn(server)
        let chat = ChatModel(library: library)
        var drawn: [String]?
        var kept: String?
        server.instead = { asked in
            guard asked.path == "/chat", asked.method == "POST" else { return nil }
            drawn = chat.shown?.map(\.body)
            chat.draft = "And then?"
            chat.keepDraft()
            kept = library.kept.last("draft", as: String.self)
            return (sent, 202)
        }
        chat.draft = "Why?"
        await chat.send()
        #expect(drawn == ["Why?"])
        #expect(kept == "Why?\nAnd then?", "the app can end before it has arrived")
        #expect(chat.leaving == nil)
        #expect(chat.shown?.map(\.id) == ["q", "m"])
        #expect(chat.draft == "And then?", "what was typed meanwhile is the next message")
        #expect(library.kept.last("draft", as: String.self) == "And then?")
    }

    @Test func aQuestionThatFailedIsAskedAgain() async throws {
        let server = Server()
        var failed = message("m", .librarian, "", .failed)
        failed.replyTo = "q"
        let history = try text(
            ChatHistory(messages: [message("q", .owner, "Why?"), failed], keepDays: 7))
        let sent = try text(
            ChatSent(message: message("q2", .owner, "Why?"), answer: message("m2", .librarian, "Because.")))
        server.instead = { asked in
            asked.path == "/chat" ? (asked.method == "POST" ? (sent, 202) : (history, 200)) : nil
        }
        let chat = ChatModel(library: try await signedIn(server))
        await chat.load()
        chat.draft = "Half typed"
        await chat.askAgain(failed)
        #expect(server.changes.first?.body["body"] as? String == "Why?")
        #expect(chat.messages?.map(\.id) == ["q", "m", "q2", "m2"])
        #expect(chat.draft == "Half typed")
    }

    @Test func anAnswerBeingWrittenShowsNoHalfMarks() {
        #expect(ChatText.settled("You saved **two pie") == "You saved **two pie**")
        #expect(ChatText.settled("You saved **two *") == "You saved **two**")
        #expect(ChatText.settled("You saved **two*") == "You saved **two**")
        #expect(ChatText.settled("You saved **") == "You saved ")
        #expect(ChatText.settled("You saved *") == "You saved ")
        #expect(ChatText.settled("Both **say** so") == "Both **say** so")
        #expect(ChatText.settled("Run `pnpm te") == "Run `pnpm te`")
        #expect(ChatText.settled("Two:\n- ") == "Two:\n")
        #expect(ChatText.settled("Two:\n- one\n2.") == "Two:\n- one\n")
        #expect(ChatText.settled("").isEmpty)
    }

    @Test func listsQuotesAndCodeKeepTheirShape() {
        let lines = ChatText.lines(of: "1. one\n   - in it\n---\n> said\n```js\nlet a = [1]\n\nlet b = 2\n```\n\nend")
        #expect(
            lines == [
                .init(kind: .item("1."), words: "one"),
                .init(kind: .item("•"), words: "in it", level: 1),
                .init(kind: .quote, words: "said"),
                .init(kind: .code, words: "let a = [1]"),
                .init(kind: .code, words: ""),
                .init(kind: .code, words: "let b = 2"),
                .init(kind: .words, words: "end"),
            ])
    }

    @Test func aTableIsReadIntoItsRows() {
        let text = "Two:\n| Name | **Where** |\n|---|:--:|\n| A \\| B | here |\n| C |\nAfter.\n\na | b"
        #expect(
            ChatText.lines(of: text) == [
                .init(kind: .words, words: "Two:"),
                .init(kind: .table([["Name", "**Where**"], ["A | B", "here"], ["C", ""]]), words: ""),
                .init(kind: .words, words: "After."),
                .init(kind: .words, words: "a | b"),
            ])
        #expect(ChatText.plain(text) == "Two:\nName\tWhere\nA | B\there\nC\t\nAfter.\na | b")
        // A line with a bar after it is no row, and a row with too many cells loses no word.
        #expect(
            ChatText.lines(of: "N | W\n---|---\nA | b\n| C | d | e |\nUse a | b | c") == [
                .init(kind: .table([["N", "W"], ["A", "b"], ["C", "d | e"]]), words: ""),
                .init(kind: .words, words: "Use a | b | c"),
            ])
        // While it is written no bar is seen before the table is one.
        #expect(ChatText.settled("Two:\n| Name | Wh") == "Two:\n")
        #expect(ChatText.settled("Two:\n| Name | Where |\n") == "Two:\n")
        #expect(ChatText.settled("Two:\n| Name | Where |\n|--") == "Two:\n")
        #expect(ChatText.settled("| N | W |\n|---|---|\n| A |") == "| N | W |\n|---|---|\n| A |")
        #expect(ChatText.settled("| N | W |\n|---|---|\n| A | he") == "| N | W |\n|---|---|\n")
    }

    @Test func modelTextIsWordsAndNeverALink() {
        let lines = ChatText.lines(
            of: "## Two\n**Bold** and [here](https://evil.example) [item:a1].\n\n- one\n  more\n2. two")
        #expect(
            lines == [
                .init(kind: .heading, words: "Two"),
                .init(kind: .words, words: "**Bold** and [here](https://evil.example)."),
                .init(kind: .item("•"), words: "one more"),
                .init(kind: .item("2."), words: "two"),
            ])
        #expect(
            ChatText.plain("## Two\n**Bold** [item:a1]\n- one") == "Two\nBold\n• one")
        let styled = ChatText.styled(lines[1].words)
        #expect(String(styled.characters) == "Bold and here.")
        #expect(styled.runs.allSatisfy { $0.link == nil })
    }

    @Test func sourcesAreListedOnceForEachItem() {
        let cited = [
            Citation(type: "item", id: "a", itemId: "a", title: "A", quote: nil),
            Citation(type: "highlight", id: "h1", itemId: "a", title: "A", quote: "x"),
            Citation(type: "highlight", id: "h2", itemId: "a", title: "A", quote: "y"),
            Citation(type: "page", id: "p", itemId: nil, title: "P", quote: nil),
        ]
        let found = ChatSource.of(cited)
        #expect(found.map(\.place) == [.item("a"), .page("p")])
        #expect(found.map(\.highlights) == [2, 0])
        #expect(found.map(\.target) == [.item("a"), .page("p")])
        // Where it rests on one passage, it opens there.
        #expect(ChatSource.of(Array(cited.prefix(2))).map(\.target) == [.item("a", at: "h1")])
    }

    // MARK: The Encyclopedia

    private func page(_ body: String, _ citations: [PageCitation], comments: [PageComment] = [])
        -> Page
    {
        Page(
            id: "p", kind: "concept", title: "Undo", summary: "", status: .active, itemId: nil,
            topicId: nil, revision: 1, unreadOnly: false, updatedAt: 1, body: body,
            citations: citations, links: [], notes: [], comments: comments, revisions: [], item: nil,
            topicItems: [], mergedInto: nil, generatedAt: nil, createdAt: 1)
    }

    private func citation(_ type: CitationType, _ id: String, item: String?) -> PageCitation {
        PageCitation(
            type: type, id: id, itemId: item, title: item, quote: nil, shelf: .reading, asOf: nil,
            capture: nil)
    }

    @Test func theContentsAreTheHeadingsAsTheyAreDrawn() {
        let drawn = page("## What **it** is\n\n#nothing\n- ## in a list\n\n### Will it last\r\nWords.", [])
        #expect(drawn.headings == ["What it is", "Will it last"])
    }

    @Test func sourcesHaveTheNumbersOfTheText() {
        let drawn = page(
            "One. [item:a][highlight:h]\n\n## No [note:head]\nTwo [figure:in]. [highlight:h][note:gone]\n\n[figure:f]\n\nThree. [item:b]",
            [
                citation(.item, "a", item: "a"), citation(.highlight, "h", item: "a"),
                citation(.item, "b", item: "b"),
            ])
        // A figure of nothing, one within a line and what is in a heading take no number.
        #expect(drawn.sources.map(\.id) == ["item:a", "highlight:h", "note:gone", "item:b"])
        #expect(drawn.sources.map(\.number) == [1, 2, 3, 4])
        #expect(drawn.sourceGroups.map { $0.sources.map(\.number) } == [[1, 2], [3], [4]])
        #expect(numberRuns([1, 2, 3, 5, 7, 8]) == "1–3, 5, 7, 8")
    }

    @Test func aPageIsKeptUntilItIsGone() async throws {
        let server = Server()
        let found = try text(page("One.", []))
        server.instead = { $0.path == "/pages/p" ? (found, 200) : nil }
        let library = try await signedIn(server)
        await PageModel(id: "p", library: library).load()
        server.isAway = true
        let later = PageModel(id: "p", library: library)
        await later.load()
        #expect(later.page?.title == "Undo")
        #expect(later.failure?.isOffline == true)

        server.isAway = false
        server.instead = { $0.path == "/pages/p" ? (#"{"error":"not found"}"#, 404) : nil }
        await later.load()
        #expect(later.page == nil)
        #expect(PageModel(id: "p", library: library).page == nil)
        #expect(library.kept.last("page:p", as: Page.self) == nil)
    }

    @Test func onlyAPageThatIsThereIsOpened() async throws {
        let server = Server()
        let found = try text(page("One.", []))
        server.instead = {
            $0.path == "/pages/p" ? (found, 200) : $0.path == "/pages/p/opened" ? ("", 204) : nil
        }
        let model = PageModel(id: "p", library: try await signedIn(server))
        var times: Int { server.asked.count { $0.path == "/pages/p/opened" } }
        await model.opened()
        #expect(times == 0)
        await model.load()
        #expect(times == 0, "reading it is not opening it")
        await model.opened()
        #expect(times == 1)
    }

    @Test func aCommentCarriesItsPassage() async throws {
        let server = Server()
        let found = try text(page("One.", []))
        server.instead = { asked in
            asked.method == "GET" && asked.path == "/pages/p"
                ? (found, 200) : asked.path == "/pages/p/comments" ? ("{}", 201) : nil
        }
        let model = PageModel(id: "p", library: try await signedIn(server))
        await model.load()
        try await model.comment(
            NewComment(
                kind: .mark, mark: .doubt, body: "Really?",
                passage: Passage(quote: "One", prefix: "", suffix: ".")))
        let sent = try #require(server.changes.first)
        #expect(sent.body["kind"] as? String == "mark")
        #expect(sent.body["mark"] as? String == "doubt")
        #expect((sent.body["passage"] as? [String: String])?["quote"] == "One")
    }

    @Test func pagesAreFoundByTheirName() async throws {
        let server = Server()
        let summaries = [("a", "The cost of undo"), ("b", "Undo logs"), ("c", "Émile")].map {
            PageSummary(
                id: $0.0, kind: "concept", title: $0.1, summary: "", status: .active, itemId: nil,
                topicId: nil, revision: 1, unreadOnly: false, updatedAt: 1)
        }
        let first = try text(PageList(pages: Array(summaries.prefix(1)), next: "a"))
        let rest = try text(PageList(pages: Array(summaries.dropFirst()), next: nil))
        server.instead = {
            $0.path == "/pages" ? ($0.query.contains("before=a") ? rest : first, 200) : nil
        }
        let model = EncyclopediaModel(library: try await signedIn(server))
        #expect(!model.isListing)
        await model.loadPages()
        model.words = "UNDO"
        #expect(model.isListing)
        #expect(model.found?.map(\.id) == ["b", "a"])
        model.words = "emile"
        #expect(model.found?.map(\.id) == ["c"])
        model.kind = "person"
        #expect(model.found?.isEmpty == true)
    }

    // MARK: What the phone keeps

    @Test func nothingOfTheLibrarianStaysAfterSigningOut() async throws {
        let server = Server()
        let found = try text(page("One.", []))
        server.instead = { $0.path == "/pages/p" ? (found, 200) : nil }
        let library = try await signedIn(server)
        await PageModel(id: "p", library: library).load()
        #expect(library.kept.last("page:p", as: Page.self) != nil)
        library.leave(withChanges: false)
        #expect(library.kept.last("page:p", as: Page.self) == nil)
    }

    @Test func aSearchResultOpensWhereItIs() {
        func result(_ kind: SearchKind, item: String?) -> SearchResult {
            SearchResult(
                kind: kind, id: "x", itemId: item, title: nil, snippet: "", pageKind: nil,
                matchedBy: [], score: 0, withheld: nil)
        }
        #expect(result(.page, item: nil).place == .page("x"))
        #expect(result(.highlight, item: "a").place == .item("a", at: "x"))
        #expect(result(.note, item: "a").place == .item("a"))
        #expect(result(.note, item: nil).place == nil)
    }
}
