import Foundation

/// The Collections kept on this phone, and what is in them (decision 1580).
extension Kept {
    // MARK: Reading them

    /// Every Collection with how many items it holds, the one that was made or filed in last first.
    /// Nil until they were read once.
    var collections: [ListedCollection]? {
        guard fact("filed", as: Bool.self) == true else { return nil }
        let found = try? database.rows(
            """
            SELECT collections.json, COUNT(items.id), COALESCE(MAX(filed.created), 0)
            FROM collections LEFT JOIN filed ON filed.collection = collections.id
            LEFT JOIN items ON items.id = filed.item AND items.deleted = 0
            GROUP BY collections.id
            """
        ) { row -> (used: Double, collection: ListedCollection)? in
            guard let one = Self.read(LibraryCollection.self, row.data(0)) else { return nil }
            return (
                max(one.createdAt, row.number(2)),
                ListedCollection(
                    id: one.id, name: one.name, notForPublication: one.notForPublication,
                    createdAt: one.createdAt, updatedAt: one.updatedAt, itemCount: row.whole(1))
            )
        }
        return (found ?? []).compactMap { $0 }.sorted { one, other in
            one.used == other.used
                ? one.collection.name.localizedStandardCompare(other.collection.name) == .orderedAscending
                : one.used > other.used
        }.map(\.collection)
    }

    func collection(_ id: String) -> LibraryCollection? {
        let found = try? database.rows(
            "SELECT json FROM collections WHERE id = ?", .text(real(id))
        ) { Self.read(LibraryCollection.self, $0.data(0)) }
        return found?.first ?? nil
    }

    /// The Collections an item is in.
    func collectionIds(of item: String) -> Set<String> {
        let found = try? database.rows(
            """
            SELECT filed.collection FROM filed JOIN collections ON collections.id = filed.collection
            WHERE filed.item = ?
            """, .text(item)
        ) { $0.text(0) }
        return Set(found ?? [])
    }

    // MARK: What the API said

    func put(_ collection: LibraryCollection, _ round: Int) throws {
        try database.run(
            "INSERT OR REPLACE INTO collections (id, json, round) VALUES (?, ?, ?)",
            .text(collection.id), .data(try Self.json(collection)), .whole(round))
    }

    func put(_ filed: CollectionItem, _ round: Int) throws {
        try database.run(
            "INSERT OR REPLACE INTO filed (collection, item, id, created, round) VALUES (?, ?, ?, ?, ?)",
            .text(filed.collectionId), .text(filed.itemId), .text(filed.id),
            .number(filed.createdAt), .whole(round))
    }

    /// Its items stay in the library.
    func remove(collection id: String) throws {
        try database.run("DELETE FROM collections WHERE id = ?", .text(id))
        try database.run("DELETE FROM filed WHERE collection = ?", .text(id))
    }

    /// The API's id for one the phone made, which can be one that was there already.
    func rename(collection phone: String, _ api: String) throws {
        try database.run("DELETE FROM collections WHERE id = ?", .text(phone))
        try database.run(
            "UPDATE OR IGNORE filed SET collection = ? WHERE collection = ?", .text(api), .text(phone))
        try database.run("DELETE FROM filed WHERE collection = ?", .text(phone))
    }

    // MARK: The member's changes

    /// What a change to the Collections does here. Made twice, it does the same.
    func makeFiled(_ edit: Edit, _ made: Double) throws {
        switch edit {
        case .makeCollection(let id, let name):
            try put(
                LibraryCollection(
                    id: id, name: name, notForPublication: false, createdAt: made, updatedAt: made),
                round)
        case .renameCollection(let id, let name, _):
            try change(collection: id) { $0.name = name }
        case .keepCollection(let id, _, let isOn):
            try change(collection: id) { $0.notForPublication = isOn }
        case .removeCollection(let id, _): try remove(collection: id)
        case .file(let item, let id, _, true):
            try database.run(
                """
                INSERT OR IGNORE INTO filed (collection, item, created, round)
                SELECT id, ?, ?, ? FROM collections WHERE id = ?
                """, .text(item), .number(made), .whole(round), .text(id))
        case .file(let item, let id, _, false):
            try database.run(
                "DELETE FROM filed WHERE collection = ? AND item = ?", .text(id), .text(item))
        default: break
        }
    }

    private func change(collection id: String, _ how: (inout LibraryCollection) -> Void) throws {
        guard var collection = collection(id) else { return }
        how(&collection)
        try put(collection, round)
    }
}
