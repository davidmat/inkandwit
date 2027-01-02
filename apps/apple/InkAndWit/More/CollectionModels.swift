import Foundation
import Observation

/// What the screens of the Collections share: they are read from the phone and changed there, and the
/// API is told when it can be (decision 1580).
extension Library {
    /// Makes one, or gives the one of that name.
    @discardableResult
    func makeCollection(_ name: String) throws -> String {
        if let there = kept.collections?.first(where: { $0.isNamed(name) }) { return there.id }
        let id = Edit.newID()
        try make(.makeCollection(id: id, name: name))
        return id
    }

    func rename(_ collection: LibraryCollection, to name: String) throws {
        let isTaken = kept.collections?.contains { $0.id != collection.id && $0.isNamed(name) }
        if isTaken == true { throw Failure.nameTaken }
        try make(.renameCollection(id: kept.real(collection.id), name: name, from: collection.name))
    }

    func keep(_ collection: LibraryCollection, fromPublication isOn: Bool) throws {
        try make(.keepCollection(id: kept.real(collection.id), name: collection.name, isOn: isOn))
    }

    func remove(_ collection: LibraryCollection) throws {
        try make(.removeCollection(id: kept.real(collection.id), name: collection.name))
    }

    func file(_ item: String, in collection: LibraryCollection, _ isIn: Bool) throws {
        try make(
            .file(item: item, collection: kept.real(collection.id), name: collection.name, isIn: isIn))
    }
}

/// Every Collection, the one that was used last first.
@Observable
final class CollectionsModel {
    private let library: Library
    private(set) var collections: [ListedCollection]?
    private(set) var failure: Failure?

    init(library: Library) {
        self.library = library
        read()
    }

    func read() { collections = library.kept.collections }

    func load() async {
        await library.sync()
        read()
        failure = library.failure
    }
}

/// One Collection and what it holds.
@Observable
final class CollectionModel {
    static let gone = Failure(
        words: String(localized: "This Collection is not in your library any more."), status: 404)

    let id: String
    private let library: Library
    private(set) var collection: LibraryCollection?
    private(set) var items: [Item] = []
    private(set) var failure: Failure?
    /// The member removed it here, and is on their way out.
    private var isRemoved = false

    init(id: String, library: Library) {
        self.id = id
        self.library = library
        read()
    }

    func read() {
        guard !isRemoved else { return }
        collection = library.kept.collection(id)
        items = library.kept.items(in: id)
        if collection != nil {
            failure = nil
        } else if library.kept.collections != nil {
            failure = Self.gone
        }
    }

    func load() async {
        await library.sync()
        read()
        // Nothing was read of any Collection yet.
        if collection == nil, failure == nil { failure = library.failure }
    }

    /// Gives the way back.
    func takeOut(_ item: Item) throws -> () throws -> Void {
        guard let collection else { throw Self.gone }
        try library.file(item.id, in: collection, false)
        return { [library] in try library.file(item.id, in: collection, true) }
    }

    func remove() throws {
        guard let collection else { throw Self.gone }
        isRemoved = true
        do { try library.remove(collection) } catch {
            isRemoved = false
            throw error
        }
    }
}

/// Which Collections an item is in, changed one press at a time.
@Observable
final class ItemCollectionsModel {
    private let item: String
    private let library: Library
    /// The rows keep their places while the sheet is open: one that moved would be pressed by mistake.
    private(set) var collections: [LibraryCollection]?
    private(set) var suggested: Set<String> = []
    private(set) var chosen: Set<String> = []
    private(set) var failure: Failure?
    /// How long the Librarian's suggestions are waited for, to stand first.
    private let patience: Duration

    init(item: String, library: Library, patience: Duration = .milliseconds(700)) {
        self.item = library.kept.real(item)
        self.library = library
        self.patience = patience
    }

    func load() async {
        guard collections == nil else { return read() }
        failure = nil
        // Only the API knows which fit, and they are no reason to wait long.
        let late = Task {
            if (try? await Task.sleep(for: patience)) != nil { show([]) }
        }
        let found = (try? await library.api.collections(for: item).suggested) ?? []
        late.cancel()
        if collections == nil { show(found) } else { suggested = Set(found) }
        guard collections == nil else { return }
        // The phone did not read its Collections yet.
        await library.sync()
        show(found)
        if collections == nil { failure = library.failure ?? .unreachable }
    }

    /// The suggested ones first, in the Librarian's order.
    private func show(_ found: [String]) {
        guard collections == nil, let all = library.kept.collections?.map(\.plain) else { return }
        suggested = Set(found)
        collections =
            found.compactMap { id in all.first { $0.id == id } }
            + all.filter { !suggested.contains($0.id) }
        read()
    }

    /// The phone's Collections as they are now, those that are new to the list first.
    func read() {
        guard let before = collections, let all = library.kept.collections?.map(\.plain) else { return }
        chosen = library.kept.collectionIds(of: item)
        let places = before.map { library.kept.real($0.id) }
        collections =
            all.filter { !places.contains($0.id) }
            + places.compactMap { id in all.first { $0.id == id } }
    }

    func toggle(_ collection: LibraryCollection) {
        attempt { try library.file(item, in: collection, !chosen.contains(collection.id)) }
    }

    /// Puts the item in the Collection of this name, which is made when there is none.
    func add(_ name: String) -> Bool {
        attempt {
            let id = try library.makeCollection(name)
            guard let made = library.kept.collection(id) else { return }
            try library.file(item, in: made, true)
        }
        return failure == nil
    }

    private func attempt(_ change: () throws -> Void) {
        failure = nil
        do { try change() } catch { failure = error as? Failure ?? .phoneFull }
        read()
    }
}
