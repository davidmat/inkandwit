import CoreSpotlight

/// What the iPhone's own search knows of an item: what it is called and where it is from.
nonisolated struct Findable: Equatable, Sendable {
    var id: String
    var title: String
    var about: String

    @MainActor init(_ item: Item) {
        id = item.id
        title = item.name
        about = item.author.map { "\($0) · \(item.place)" } ?? item.place
    }
}

nonisolated protocol PhoneIndex: Sendable {
    func add(_ things: [Findable]) async
    func remove(_ ids: [String]) async
    func clear() async
}

nonisolated struct SystemIndex: PhoneIndex {
    private static let domain = "library"

    func add(_ things: [Findable]) async {
        let items = things.map { thing in
            let words = CSSearchableItemAttributeSet(contentType: .content)
            words.title = thing.title
            words.contentDescription = thing.about
            return CSSearchableItem(
                uniqueIdentifier: thing.id, domainIdentifier: Self.domain, attributeSet: words)
        }
        try? await CSSearchableIndex.default().indexSearchableItems(items)
    }

    func remove(_ ids: [String]) async {
        try? await CSSearchableIndex.default().deleteSearchableItems(withIdentifiers: ids)
    }

    func clear() async {
        try? await CSSearchableIndex.default().deleteSearchableItems(
            withDomainIdentifiers: [Self.domain])
    }
}

/// Keeps the titles of the library in the iPhone's own search (decision 1138). They stay on the
/// phone, and leave it with the library.
final class PhoneSearch {
    private let index: (any PhoneIndex)?
    /// What the search holds. Nothing is known of it until the library was read once.
    private var held: [String: Findable]?
    /// One change after the other, so what signing out takes away is not put back.
    private(set) var running: Task<Void, Never>?

    init(_ index: (any PhoneIndex)?) { self.index = index }

    func hold(_ items: [Item]) {
        let now = Dictionary(items.map { ($0.id, Findable($0)) }) { first, _ in first }
        guard let index, now != held else { return }
        let before = held
        held = now
        let gone = before.map { $0.keys.filter { now[$0] == nil } } ?? []
        let new = now.values.filter { before?[$0.id] != $0 }
        then {
            if before == nil { await index.clear() }
            if !gone.isEmpty { await index.remove(gone) }
            if !new.isEmpty { await index.add(new) }
        }
    }

    func clear() {
        guard let index else { return }
        held = [:]
        then { await index.clear() }
    }

    private func then(_ change: @escaping @Sendable () async -> Void) {
        running = Task { [running] in
            await running?.value
            await change()
        }
    }
}
