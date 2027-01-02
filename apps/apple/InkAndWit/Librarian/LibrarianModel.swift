import Foundation

/// The Librarian's three places, which the tab bar holds as one (decision 850). They live as long as
/// the member is signed in, so an answer is still written, and words half typed are still there,
/// when another tab was looked at.
@Observable
final class LibrarianModel {
    enum Place: String, CaseIterable, Identifiable {
        case bulletin, chat, encyclopedia
        var id: Self { self }
        var words: String {
            switch self {
            case .bulletin: String(localized: "Bulletin")
            case .chat: String(localized: "Chat")
            case .encyclopedia: String(localized: "Encyclopedia")
            }
        }
    }

    var place = Place.bulletin
    let bulletin: BulletinModel
    let chat: ChatModel
    let encyclopedia: EncyclopediaModel
    private let library: Library

    init(library: Library) {
        self.library = library
        bulletin = BulletinModel(library: library)
        chat = ChatModel(library: library)
        encyclopedia = EncyclopediaModel(library: library)
        #if DEBUG
            // The tests and the pictures open the Librarian at a place.
            if let asked = UserDefaults.standard.string(forKey: "librarian") {
                place = Place(rawValue: asked) ?? .bulletin
            }
        #endif
    }

    /// Takes one of a card's actions. The item it led to, when it did.
    func act(on card: Card, _ action: String) async throws -> String? {
        let acted = try await library.api.act(on: card.id, action)
        take(acted.card)
        Task { await library.sync() }
        return acted.itemId
    }

    func dismiss(_ card: Card) async throws {
        take(try await library.api.dismiss(card.id))
    }

    /// Opens Chat about a card.
    func discuss(_ card: Card) {
        chat.subject = card
        place = .chat
    }

    /// A card on the board and in an answer is one card: what is done to it shows in both.
    private func take(_ card: Card) {
        bulletin.put(card)
        chat.put(card)
    }
}

/// The Bulletin's board, or the cards that left it.
@Observable
final class BulletinModel {
    private let library: Library
    private let isHistory: Bool
    private(set) var cards: [Card]?
    private(set) var hasMore = false
    private(set) var failure: Failure?
    /// The board ends before its last card, because the rest could not be read.
    private(set) var isCutShort = false
    /// Goes up with each reading and each change: an answer to an earlier question is not shown.
    private var turn = 0
    private var next: String?
    private var isReadingMore = false
    /// What the board showed since the app was opened, and what of it the API was not told yet.
    private var seen: Set<String> = []
    private var untold: Set<String> = []
    private var isTelling = false

    init(library: Library, isHistory: Bool = false) {
        self.library = library
        self.isHistory = isHistory
        cards = library.kept.last(name, as: CardList.self)?.cards
    }

    private var name: String { isHistory ? "history" : "bulletin" }

    /// How many cards the member did not see yet.
    var fresh: Int { cards?.count { $0.state == .new && !seen.contains($0.id) } ?? 0 }

    func load() async {
        turn += 1
        let mine = turn
        do {
            let found = try await library.read(name) { try await page(before: nil) }
            guard mine == turn else { return }
            cards = found.cards
            next = found.next
            hasMore = next != nil
            isCutShort = false
            failure = nil
        } catch let failure as Failure {
            if mine == turn { self.failure = failure }
        } catch {}
        tell()
    }

    func more() async {
        guard let before = next, !isReadingMore else { return }
        isReadingMore = true
        defer { isReadingMore = false }
        let mine = turn
        do {
            let found = try await page(before: before)
            guard mine == turn else { return }
            let there = Set(cards?.map(\.id) ?? [])
            cards = (cards ?? []) + found.cards.filter { !there.contains($0.id) }
            next = found.next
            hasMore = next != nil
        } catch let failure as Failure {
            if mine == turn {
                self.failure = failure
                hasMore = false
                isCutShort = true
            }
        } catch {}
    }

    /// Asks for the rest once more: the board does so itself when it shows that there is more.
    func again() {
        isCutShort = false
        hasMore = next != nil
    }

    /// The day's changes are no card here: what the Librarian changed is a list of its own. A page
    /// of nothing else is passed over.
    private func page(before: String?) async throws -> CardList {
        var before = before
        while true {
            let found = try await library.api.bulletin(history: isHistory, before: before)
            let shown = found.cards.filter { $0.kind != .changes }
            guard shown.isEmpty, let next = found.next, next != before else {
                return CardList(cards: shown, next: found.next)
            }
            before = next
        }
    }

    func put(_ card: Card) {
        turn += 1
        guard let at = cards?.firstIndex(where: { $0.id == card.id }) else { return }
        cards?[at] = card
        guard library.me != nil else { return }
        try? library.kept.keep(CardList(cards: cards ?? [], next: next), as: name)
    }

    /// The card was on the screen for a moment, so it is new no longer (decision 823). The board
    /// stays as it was drawn until it is read again.
    func saw(_ card: Card) {
        guard card.state == .new, seen.insert(card.id).inserted else { return }
        untold.insert(card.id)
        // What is kept says so as well: the widgets count from it.
        if var list = library.kept.last(name, as: CardList.self),
            let at = list.cards.firstIndex(where: { $0.id == card.id && $0.state == .new })
        {
            list.cards[at].state = .seen
            try? library.kept.keep(list, as: name)
        }
        tell()
    }

    /// Tells the API what was seen, the cards seen together at once. What it does not take is told
    /// with the next one, or when the board is read again.
    private func tell() {
        guard !untold.isEmpty, !isTelling else { return }
        isTelling = true
        Task {
            defer { isTelling = false }
            try? await Task.sleep(for: .milliseconds(250))
            while !untold.isEmpty {
                let some = Array(untold.prefix(50))
                do { try await library.api.saw(some) } catch { return }
                untold.subtract(some)
            }
        }
    }
}

/// The one conversation with the Librarian, as long as the API keeps it.
@Observable
final class ChatModel {
    /// The longest message the API takes (`ChatSend` in packages/schema).
    static let longest = 4000

    private let library: Library
    private(set) var messages: [ChatMessage]?
    private(set) var failure: Failure?
    private(set) var isSending = false
    /// A message on its way, in the conversation before the API has it.
    private(set) var leaving: ChatMessage?
    /// The answer that was finished last while the app was open.
    private(set) var finished: ChatMessage?
    var draft: String
    /// The card the next message is about.
    var subject: Card?
    /// Goes up with each message sent: a conversation asked for before it does not hold it.
    private var turn = 0
    /// How many days the API keeps a message, as it last said.
    private var keepDays = 7
    private var following: [String: Task<Void, Never>] = [:]

    init(library: Library) {
        self.library = library
        draft = library.kept.last("draft", as: String.self) ?? ""
        if let kept = library.kept.last("chat", as: ChatHistory.self) {
            // What the API let go of since is not shown.
            let day = 24.0 * 3_600_000
            let first = milliseconds() - Double(kept.keepDays) * day
            messages = kept.messages.filter { $0.createdAt >= first }
            keepDays = kept.keepDays
        }
    }

    /// The conversation as it is drawn, with the message that is on its way.
    var shown: [ChatMessage]? { leaving.map { (messages ?? []) + [$0] } ?? messages }

    /// Whether an answer is on its way. One that was cut off, and is not asked for now, is not.
    func isWriting(_ message: ChatMessage) -> Bool {
        !message.isFinished && following[message.id] != nil
    }

    func load() async {
        let mine = turn
        do {
            let found = try await library.read("chat") { try await library.api.chat() }
            guard mine == turn, !isSending else { return }
            messages = found.messages
            keepDays = found.keepDays
            failure = nil
            for message in found.messages where !message.isFinished { follow(message.id) }
        } catch let failure as Failure {
            if mine == turn { self.failure = failure }
        } catch {}
    }

    func send() async {
        let words = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, !isSending else { return }
        guard words.utf16.count <= Self.longest else {
            failure = Self.tooLong
            return
        }
        let card = subject
        // What is typed while it is sent is the next message.
        draft = ""
        subject = nil
        guard await !say(words, about: card) else { return }
        // What was typed is in the field again, to send once more.
        draft = [words, draft].filter { !$0.isEmpty }.joined(separator: "\n")
        subject = subject ?? card
    }

    /// Asks a question that was asked outside the app, of Siri or in a shortcut. What was half typed
    /// stays in the field, and so does the question when it could not be sent, with the reason.
    func ask(_ question: String) async {
        let words = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        // The conversation first, which the question is then a part of.
        if messages == nil { await load() }
        while isSending { try? await Task.sleep(for: .milliseconds(100)) }
        let isTooLong = words.utf16.count > Self.longest
        if !isTooLong, await say(words, about: nil) { return }
        draft = [words, draft].filter { !$0.isEmpty }.joined(separator: "\n")
        if isTooLong { failure = Self.tooLong }
        keepDraft()
    }

    private static let tooLong = Failure(
        words: String(localized: "A message can be up to \(longest) characters."), status: 0)

    /// The question of an answer that failed, asked once more.
    func askAgain(_ answer: ChatMessage) async {
        guard !isSending, let question = question(of: answer) else { return }
        // A question that did not leave is in the conversation still, and is no draft.
        if await !say(question.body, about: question.subject) { keepDraft() }
    }

    /// The member's own message that an answer is to.
    func question(of answer: ChatMessage) -> ChatMessage? {
        messages?.first { $0.id == answer.replyTo && $0.author == .owner }
    }

    /// Whether the API took the message.
    private func say(_ words: String, about card: Card?) async -> Bool {
        isSending = true
        turn += 1
        failure = nil
        leaving = ChatMessage(
            id: "leaving", author: .owner, authorName: nil, body: words, outside: nil, citations: [],
            steps: [], status: .pending, replyTo: nil, subject: card, cards: [], pageId: nil,
            createdAt: milliseconds())
        defer {
            isSending = false
            leaving = nil
        }
        do {
            let sent = try await library.api.say(words, about: card?.id)
            leaving = nil
            keepDraft()
            put(sent.message)
            put(sent.answer)
            keep()
            if !sent.answer.isFinished { follow(sent.answer.id) }
            return true
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
        return false
    }

    /// Makes a page of an answer.
    func save(_ answer: ChatMessage) async throws {
        put(try await library.api.savePage(of: answer.id).message)
        keep()
    }

    /// Words half typed are there when the app is opened again.
    func keepDraft() {
        // Signed out, the phone keeps nothing for the member who comes next.
        guard library.me != nil else { return }
        // A message on its way is not known to have arrived.
        let words = [leaving?.body ?? "", draft].filter { !$0.isEmpty }.joined(separator: "\n")
        if words.isEmpty {
            library.kept.forget("draft")
        } else {
            try? library.kept.keep(words, as: "draft")
        }
    }

    /// Nobody is there to read the answers any more.
    func leave() {
        for task in following.values { task.cancel() }
        following = [:]
    }

    func put(_ card: Card) {
        guard let held = messages else { return }
        messages = held.map { message in
            var message = message
            message.cards = message.cards.map { $0.id == card.id ? card : $0 }
            return message
        }
        keep()
    }

    private func put(_ message: ChatMessage) {
        if let at = messages?.firstIndex(where: { $0.id == message.id }) {
            messages?[at] = message
        } else {
            messages = (messages ?? []) + [message]
        }
    }

    private func keep() {
        guard library.me != nil, let messages else { return }
        try? library.kept.keep(ChatHistory(messages: messages, keepDays: keepDays), as: "chat")
    }

    private func follow(_ answer: String) {
        guard following[answer] == nil else { return }
        following[answer] = Task {
            await wait(for: answer)
            if !Task.isCancelled { following[answer] = nil }
        }
    }

    private func finish(_ answer: String) {
        keep()
        finished = messages?.first { $0.id == answer }
    }

    /// Shows an answer as it is written. The stream is a convenience: the API keeps the answer, so
    /// when the stream ends early the conversation is read, and the stream taken up again.
    private func wait(for answer: String) async {
        for _ in 0..<40 {
            var isFinished = false
            try? await library.api.follow(answer) { message in
                put(message)
                isFinished = message.isFinished
            }
            guard !Task.isCancelled else { return }
            if isFinished {
                finish(answer)
                return
            }
            if let found = try? await library.api.chat() {
                guard !Task.isCancelled,
                    let message = found.messages.first(where: { $0.id == answer })
                else { return }
                put(message)
                if message.isFinished {
                    finish(answer)
                    return
                }
            }
            guard (try? await Task.sleep(for: .seconds(3))) != nil else { return }
        }
    }
}

extension ChatMessage {
    var isFinished: Bool { status == .done || status == .failed }
}

/// The Encyclopedia's index, and the names of its pages.
@Observable
final class EncyclopediaModel {
    private let library: Library
    private(set) var index: EncyclopediaIndex?
    private(set) var pages: [PageSummary]?
    private(set) var failure: Failure?
    /// The kind of page that is listed; none for the home.
    var kind: String?
    /// What is typed to find a page by its name.
    var words = ""
    private var isReadingPages = false

    init(library: Library) {
        self.library = library
        index = library.kept.last("encyclopedia", as: EncyclopediaIndex.self)
        pages = library.kept.last("pages", as: [PageSummary].self)
    }

    /// A list of pages is asked for, in place of the home.
    var isListing: Bool { kind != nil || !asked.isEmpty }
    private var asked: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

    func load() async {
        do {
            index = try await library.read("encyclopedia") { try await library.api.encyclopedia() }
            failure = nil
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
    }

    /// Reads the name of every page, once one is looked for.
    func loadPages() async {
        guard !isReadingPages else { return }
        isReadingPages = true
        defer { isReadingPages = false }
        do {
            pages = try await library.readPages()
            failure = nil
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
    }

    /// The pages of the chosen kind whose name holds every word typed: those that begin with the
    /// words first, and otherwise the one that changed last.
    var found: [PageSummary]? {
        guard let pages else { return nil }
        let there = pages.filter { kind == nil || $0.kind == kind }
        let words = Self.folded(asked)
        guard !words.isEmpty else { return there }
        let each = words.split(separator: " ")
        let named = there.filter { page in
            let name = Self.folded(page.title)
            return each.allSatisfy { name.contains($0) }
        }
        let begins = named.filter { Self.folded($0.title).hasPrefix(words) }
        return begins + named.filter { !Self.folded($0.title).hasPrefix(words) }
    }

    func name(of kind: String) -> String {
        index?.kinds.first { $0.key == kind }?.name ?? kindWords(kind)
    }

    private static func folded(_ words: String) -> String {
        words.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }
}
