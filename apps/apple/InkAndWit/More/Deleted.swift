import SwiftUI

/// What was deleted and can still come back.
@Observable
final class DeletedModel {
    private let library: Library
    private(set) var items: [Item]?
    private(set) var failure: Failure?
    private(set) var isErasing = false

    init(library: Library) {
        self.library = library
        items = library.kept.last("deleted", as: ItemList.self).map { still($0.items) }
    }

    func load() async {
        // What was deleted here a moment ago is in the list too.
        await library.sync()
        do {
            let found = try await library.read("deleted") { try await library.api.deleted() }
            items = still(found.items)
            failure = nil
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
    }

    /// Without those that are on their way back.
    private func still(_ items: [Item]) -> [Item] {
        let back = library.kept.waiting().compactMap { waiting -> String? in
            if case .restore(let item) = waiting.edit { return item }
            return nil
        }
        return items.filter { !back.contains($0.id) }
    }

    func restore(_ item: Item) throws {
        try library.make(.restore(item: item.id))
        drop(item)
    }

    /// Deletes these for good. Those before one that could not be are gone all the same.
    func erase(_ gone: [Item]) async throws {
        guard !isErasing else { return }
        isErasing = true
        defer { isErasing = false }
        for item in gone {
            try await library.api.erase(item.id)
            drop(item)
        }
    }

    private func drop(_ item: Item) {
        items?.removeAll { $0.id == item.id }
        guard library.me != nil else { return }
        try? library.kept.keep(ItemList(items: items ?? [], next: nil), as: "deleted")
    }
}

struct DeletedScreen: View {
    @Environment(AppModel.self) private var app

    var body: some View { DeletedPage(library: app.library) }
}

private struct DeletedPage: View {
    @Environment(AppModel.self) private var app
    @State private var model: DeletedModel
    /// What the member is asked about before it is deleted for good.
    @State private var asked: [Item] = []
    @State private var isAsking = false

    init(library: Library) { _model = State(wrappedValue: DeletedModel(library: library)) }

    var body: some View {
        Loaded(thing: model.items, failure: model.failure, load: model.load) { items in
            List(items) { item in
                VStack(alignment: .leading, spacing: 5) {
                    ItemRow(item: item)
                    HStack(spacing: 20) {
                        Button("Restore") { restore(item) }
                            .accessibilityLabel("Restore \(item.name)")
                        Button("Delete permanently") { ask([item]) }
                            .accessibilityLabel("Delete \(item.name) permanently")
                    }
                    .buttonStyle(QuietButton())
                    .disabled(model.isErasing)
                }
                .paperRow()
            }
            .listStyle(.plain)
            .onPaper()
            .refreshable { await model.load() }
            .overlay {
                if items.isEmpty {
                    NothingHere(
                        title: "Nothing deleted",
                        words:
                            "Deleted items are out of the library, out of search and out of the Librarian's reach until you restore them or delete them permanently."
                    )
                }
            }
        }
        .navigationTitle("Deleted")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let items = model.items, items.count > 1 {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Empty Deleted") { ask(items) }.disabled(model.isErasing)
                }
            }
        }
        .alert(question, isPresented: $isAsking) {
            let items = asked
            Button(items.count == 1 ? "Delete permanently" : "Delete all", role: .destructive) {
                Task {
                    do { try await model.erase(items) } catch { app.say(error) }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Highlights and notes go with it. This cannot be undone.")
        }
        .task { await model.load() }
    }

    private var question: String {
        asked.count == 1
            ? "Delete “\(asked[0].name)” permanently?" : "Delete all \(asked.count) permanently?"
    }

    private func ask(_ items: [Item]) {
        asked = items
        isAsking = true
    }

    private func restore(_ item: Item) {
        do {
            try model.restore(item)
            app.notice = Notice(words: "Restored “\(item.name)” to \(item.shelf.words).")
        } catch {
            app.say(error)
        }
    }
}
