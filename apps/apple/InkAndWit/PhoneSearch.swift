import CoreSpotlight

/// What the iPhone's own search knows of an item or a page of the Encyclopedia (decisions 1138 and
/// 1413).
nonisolated struct Findable: Codable, Equatable, Sendable {
    var id: String
    var title: String
    /// Shown under the title, and found by.
    var about: String
    /// Its Topics and tags.
    var words: [String] = []
    /// The member's highlights.
    var text = ""

    init(_ item: Item, _ details: ItemEnrichment?, _ highlights: [Highlight]) {
        id = item.id
        title = item.name
        let origin = item.author.map { "\($0) · \(item.place)" } ?? item.place
        about = [origin, details?.summary].compactMap { $0 }.joined(separator: "\n")
        words = (details?.topics.map(\.name) ?? []) + (details?.tags.map(\.name) ?? [])
        text = highlights.map(\.quote).filter { !$0.isEmpty }.joined(separator: "\n")
    }

    init(_ page: PageSummary) {
        id = Self.page + page.id
        title = page.title
        about = page.summary
    }

    /// An item is known by its id alone, and a page by this before it.
    private static let page = "page:"

    /// What a result opens.
    static func place(of id: String) -> LibraryPlace {
        id.hasPrefix(page) ? .page(String(id.dropFirst(page.count))) : .item(id)
    }
}

nonisolated protocol PhoneIndex: Sendable {
    /// False when the phone did not take them.
    func add(_ things: [Findable]) async -> Bool
    func remove(_ ids: [String]) async -> Bool
    func clear() async -> Bool
}

nonisolated struct SystemIndex: PhoneIndex {
    private static let domain = "library"

    func add(_ things: [Findable]) async -> Bool {
        let found = things.map { thing in
            let words = CSSearchableItemAttributeSet(contentType: .content)
            words.title = thing.title
            words.contentDescription = thing.about
            if !thing.words.isEmpty { words.keywords = thing.words }
            if !thing.text.isEmpty { words.textContent = thing.text }
            let one = CSSearchableItem(
                uniqueIdentifier: thing.id, domainIdentifier: Self.domain, attributeSet: words)
            // By itself the system lets go of it after a month, and is not told of it again.
            one.expirationDate = .distantFuture
            return one
        }
        do { try await CSSearchableIndex.default().indexSearchableItems(found) } catch { return false }
        return true
    }

    func remove(_ ids: [String]) async -> Bool {
        do {
            try await CSSearchableIndex.default().deleteSearchableItems(withIdentifiers: ids)
        } catch { return false }
        return true
    }

    func clear() async -> Bool {
        do {
            try await CSSearchableIndex.default().deleteSearchableItems(
                withDomainIdentifiers: [Self.domain])
        } catch { return false }
        return true
    }
}

/// Keeps the library in the iPhone's own search. It stays on the phone, and leaves it with the
/// library.
final class PhoneSearch {
    /// How many items are told of at a time.
    static let batch = 100

    private let index: (any PhoneIndex)?
    /// Goes up when the library leaves the phone, which ends what is being told.
    private var turn = 0
    /// One change after the other, so what signing out takes away is not put back.
    private(set) var running: Task<Void, Never>?

    init(_ index: (any PhoneIndex)?) { self.index = index }

    /// Tells the search what changed in the library since it was last told. What it was told is
    /// noted in the library, so what is not done in time is done the next time.
    func tell(_ kept: Kept) {
        // In memory, nothing is known of what the search was told before.
        guard let index, !kept.isHomeless else { return }
        let mine = turn
        then { [weak self] in
            guard self?.turn == mine else { return }
            if !kept.isTold {
                guard await index.clear(), self?.turn == mine else { return }
                try? kept.tellAll()
            }
            while self?.turn == mine {
                let batch = kept.untold(limit: Self.batch)
                guard !batch.isEmpty else { break }
                let (new, gone) = await batch.read()
                if !gone.isEmpty { guard await index.remove(gone) else { return } }
                if !new.isEmpty { guard await index.add(new) else { return } }
                guard self?.turn == mine, (try? kept.wasTold(batch)) != nil else { return }
            }
            guard self?.turn == mine, let pages = kept.untoldPages() else { return }
            let (new, gone, now) = await pages.read()
            if !gone.isEmpty { guard await index.remove(gone) else { return } }
            if !new.isEmpty { guard await index.add(new) else { return } }
            if self?.turn == mine { try? kept.wasTold(now, read: pages.used) }
        }
    }

    func clear() {
        guard let index else { return }
        turn += 1
        // At once, and once more after what was on its way, which may still arrive: the phone takes
        // what it is told in its own time.
        running = Task { [running] in
            _ = await index.clear()
            await running?.value
            _ = await index.clear()
        }
    }

    private func then(_ change: @escaping () async -> Void) {
        running = Task { [running] in
            await running?.value
            await change()
        }
    }
}

// MARK: What the library still has to tell

/// Items that changed, as their rows have them: they are read away from the thread that draws.
nonisolated struct Untold: Sendable {
    struct One: Sendable {
        var place: Int
        var id: String
        /// None when it is in the library no more.
        var item: Data?
        var details: Data
        var highlights: [Data] = []
    }

    var items: [One]
    var isEmpty: Bool { items.isEmpty }

    @concurrent func read() async -> (new: [Findable], gone: [String]) {
        var new: [Findable] = []
        var gone: [String] = []
        for one in items {
            guard let item = one.item.flatMap({ Kept.read(Item.self, $0) }) else {
                gone.append(one.id)
                continue
            }
            new.append(
                Findable(
                    item, Kept.read(ItemEnrichment.self, one.details),
                    one.highlights.compactMap { Kept.read(Highlight.self, $0) }
                        .sorted { $0.createdAt < $1.createdAt }))
        }
        return (new, gone)
    }
}

/// The pages of the Encyclopedia that are known here, and those the search knows.
nonisolated struct UntoldPages: Sendable {
    /// The list of all pages, and the index, which is read more often.
    var pages: Data?
    var index: Data?
    var told: Data?
    /// When the newer of the two was read.
    var used: Double

    @concurrent func read() async -> (new: [Findable], gone: [String], now: [String: Findable]) {
        let index = index.flatMap { Kept.read(EncyclopediaIndex.self, $0) }
        var known: [PageSummary] = pages.flatMap { Kept.read([PageSummary].self, $0) } ?? []
        for topic in index?.topics ?? [] { known += [topic.page] + topic.pages }
        known += (index?.recent ?? []).map(\.page)
        // The one that changed last says what the page is called now.
        var newest: [String: PageSummary] = [:]
        for page in known where (newest[page.id]?.updatedAt ?? 0) <= page.updatedAt {
            newest[page.id] = page
        }
        var now: [String: Findable] = [:]
        for page in newest.values {
            let found = Findable(page)
            now[found.id] = found
        }
        let before = told.flatMap { Kept.read([String: Findable].self, $0) } ?? [:]
        let new = now.values.filter { before[$0.id] != $0 }
        return (new, before.keys.filter { now[$0] == nil }, now)
    }
}

extension Kept {
    /// What is told of an item. Another number has the search told of everything again.
    private static let telling = 2

    /// Whether the search holds what this library told it, and nothing else.
    var isTold: Bool { fact("told", as: Int.self) == Self.telling }

    /// The search is empty: all there is has to be told.
    func tellAll() throws {
        try database.together {
            try database.script(
                """
                DELETE FROM untold;
                INSERT INTO untold (item) SELECT id FROM items ORDER BY created;
                DELETE FROM facts WHERE name IN ('toldPages', 'toldPagesAt');
                """)
            try set("told", to: Self.telling)
        }
    }

    /// The items the search was not told of, the one that changed last first.
    func untold(limit: Int) -> Untold {
        let rows = try? database.rows(
            """
            SELECT untold.place, untold.item, items.json, texts.enrichment
            FROM untold LEFT JOIN items ON items.id = untold.item AND items.deleted = 0
            LEFT JOIN texts ON texts.item = untold.item
            ORDER BY untold.place DESC LIMIT ?
            """, .whole(limit)
        ) { row in
            Untold.One(
                place: row.whole(0), id: row.text(1), item: row.isNull(2) ? nil : row.data(2),
                details: row.data(3))
        }
        return Untold(
            items: (rows ?? []).map { one in
                var one = one
                one.highlights = (try? database.rows(
                    "SELECT json FROM highlights WHERE item = ?", .text(one.id)) { $0.data(0) }) ?? []
                return one
            })
    }

    /// One that changed again meanwhile has another place by now, and stays.
    func wasTold(_ batch: Untold) throws {
        try database.together {
            for one in batch.items {
                try database.run("DELETE FROM untold WHERE place = ?", .whole(one.place))
            }
        }
    }

    /// Nothing when neither list of the pages was read since the search was told.
    func untoldPages() -> UntoldPages? {
        let lists = (try? database.rows(
            "SELECT name, json, used FROM lasts WHERE name IN ('pages', 'encyclopedia')"
        ) { (name: $0.text(0), json: $0.data(1), used: $0.number(2)) }) ?? []
        guard let used = lists.map(\.used).max(), used > fact("toldPagesAt", as: Double.self) ?? 0
        else { return nil }
        let told = try? database.rows("SELECT value FROM facts WHERE name = 'toldPages'") {
            $0.data(0)
        }
        return UntoldPages(
            pages: lists.first { $0.name == "pages" }?.json,
            index: lists.first { $0.name == "encyclopedia" }?.json, told: told?.first, used: used)
    }

    func wasTold(_ pages: [String: Findable], read: Double) throws {
        try database.together {
            try set("toldPages", to: pages)
            try set("toldPagesAt", to: read)
        }
    }
}
