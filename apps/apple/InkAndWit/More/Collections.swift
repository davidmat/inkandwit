import SwiftUI

/// "4 items", as a Collection says what it holds.
private func holds(_ count: Int) -> String { count == 1 ? "1 item" : "\(count) items" }

private func line(_ count: Int, _ isKept: Bool) -> String {
    [holds(count), isKept ? "Not for publication" : nil].compactMap { $0 }.joined(separator: " · ")
}

/// Every Collection, by name.
@Observable
final class CollectionsModel {
    private let library: Library
    private(set) var collections: [ListedCollection]?
    private(set) var failure: Failure?

    init(library: Library) {
        self.library = library
        collections = library.kept.last("collections", as: CollectionList.self)?.collections
    }

    func load() async {
        do {
            collections = try await library.read("collections") {
                try await library.api.collections()
            }.collections
            failure = nil
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
    }

    func make(_ name: String) async throws {
        _ = try await library.api.makeCollection(name)
        await load()
    }
}

struct CollectionsScreen: View {
    @Environment(AppModel.self) private var app

    var body: some View { CollectionsPage(library: app.library) }
}

private struct CollectionsPage: View {
    @Environment(AppModel.self) private var app
    @State private var model: CollectionsModel
    @State private var isNaming = false
    @State private var name = ""

    init(library: Library) { _model = State(wrappedValue: CollectionsModel(library: library)) }

    var body: some View {
        Loaded(thing: model.collections, failure: model.failure, load: model.load) { collections in
            List(collections) { collection in
                NavigationLink(value: LibraryPlace.collection(collection.id)) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(collection.name).font(.rowTitle).foregroundStyle(Ink.ink)
                        Text(line(collection.itemCount, collection.notForPublication))
                            .font(.meta).foregroundStyle(Ink.inkMuted)
                    }
                    .accessibilityElement(children: .combine)
                }
                .paperRow()
            }
            .listStyle(.plain)
            .onPaper()
            .refreshable { await model.load() }
            .overlay {
                if collections.isEmpty {
                    NothingHere(
                        title: "No Collections yet",
                        words:
                            "Collections are groupings you make, like playlists, and an item can be in as many as you like."
                    )
                }
            }
        }
        .navigationTitle("Collections")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("New Collection", systemImage: "plus") {
                    name = ""
                    isNaming = true
                }
                .barSign()
            }
        }
        .alert("New Collection", isPresented: $isNaming) {
            TextField("Name", text: $name)
            Button("Make it") { make() }
            Button("Cancel", role: .cancel) {}
        }
        // Each time it is come back to: one may have been renamed or removed meanwhile.
        .onAppear { Task { await model.load() } }
    }

    private func make() {
        let name = String(self.name.trimmed.prefix(100))
        guard !name.isEmpty else { return }
        Task {
            do { try await model.make(name) } catch { app.say(error) }
        }
    }
}

/// One Collection and what it holds.
@Observable
final class CollectionModel {
    let id: String
    private let library: Library
    private(set) var detail: CollectionDetail?
    private(set) var failure: Failure?

    init(id: String, library: Library) {
        self.id = id
        self.library = library
        detail = library.kept.last("collection:\(id)", as: CollectionDetail.self)
    }

    /// As the phone has them now, which knows a move the API was not told of yet.
    var items: [Item] { detail?.items.map { library.kept.item($0.id) ?? $0 } ?? [] }

    func load() async {
        do {
            detail = try await library.read("collection:\(id)") {
                try await library.api.collection(id)
            }
            failure = nil
        } catch let failure as Failure {
            self.failure = failure
            if failure.status == 404 {
                detail = nil
                library.kept.forget("collection:\(id)")
            }
        } catch {}
    }

    func rename(to name: String) async throws {
        _ = try await library.api.rename(collection: id, to: name)
        await load()
    }

    func keep(fromPublication kept: Bool) async throws {
        _ = try await library.api.keep(collection: id, fromPublication: kept)
        await load()
    }

    func remove(_ item: Item) async throws {
        try await library.api.remove(item.id, fromCollection: id)
        await load()
    }

    func remove() async throws {
        try await library.api.removeCollection(id)
        library.kept.forget("collection:\(id)")
    }
}

struct CollectionScreen: View {
    let id: String
    @Environment(AppModel.self) private var app

    var body: some View { CollectionPage(id: id, library: app.library) }
}

private struct CollectionPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var model: CollectionModel
    @State private var isRenaming = false
    @State private var isRemoving = false
    @State private var name = ""

    init(id: String, library: Library) {
        _model = State(wrappedValue: CollectionModel(id: id, library: library))
    }

    var body: some View {
        Loaded(thing: model.detail, failure: model.failure, load: model.load) { detail in
            List {
                Text(line(detail.items.count, detail.collection.notForPublication))
                    .font(.meta)
                    .foregroundStyle(Ink.inkMuted)
                    .paperRow()
                    .listRowSeparator(.hidden)
                ForEach(model.items) { item in
                    NavigationLink(value: LibraryPlace.item(item.id)) {
                        ItemRow(item: item, showsShelf: true)
                    }
                    .navigationLinkIndicatorVisibility(.hidden)
                    .paperRow()
                    .swipeActions(edge: .trailing) {
                        Button("Take out", systemImage: "minus.circle") {
                            act { try await model.remove(item) }
                        }
                        .tint(Ink.inkMuted.color)
                    }
                }
            }
            .listStyle(.plain)
            .onPaper()
            .refreshable { await model.load() }
            .overlay {
                if detail.items.isEmpty {
                    NothingHere(
                        title: "Nothing in it yet",
                        words: "Hold an item in a list, or open its More menu, and choose Collections.")
                }
            }
        }
        .navigationTitle(model.detail?.collection.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let collection = model.detail?.collection {
                ToolbarItem(placement: .topBarTrailing) { menu(collection).barSign() }
            }
        }
        .alert("Rename Collection", isPresented: $isRenaming) {
            TextField("Name", text: $name)
            Button("Rename") {
                let name = String(self.name.trimmed.prefix(100))
                if !name.isEmpty { act { try await model.rename(to: name) } }
            }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog(
            "Remove this Collection?", isPresented: $isRemoving, titleVisibility: .visible
        ) {
            Button("Remove Collection", role: .destructive) {
                act {
                    try await model.remove()
                    app.notice = Notice(words: "Collection removed. Its items are still in the library.")
                    dismiss()
                }
            }
        } message: {
            Text("Its items stay in the library.")
        }
        .task { await model.load() }
    }

    private func menu(_ collection: LibraryCollection) -> some View {
        Menu("More", systemImage: "ellipsis") {
            Button("Rename…", systemImage: "pencil") {
                name = collection.name
                isRenaming = true
            }
            // The Publicist never uses what is in it.
            Toggle(
                "Not for publication",
                isOn: Binding(
                    get: { collection.notForPublication },
                    set: { kept in act { try await model.keep(fromPublication: kept) } }))
            Button("Remove Collection", systemImage: "trash", role: .destructive) {
                isRemoving = true
            }
        }
    }

    private func act(_ change: @escaping () async throws -> Void) {
        Task {
            do { try await change() } catch { app.say(error) }
        }
    }
}

/// Which Collections an item is in, changed one press at a time.
@Observable
final class ItemCollectionsModel {
    private let item: String
    private let library: Library
    private(set) var collections: [LibraryCollection]?
    private(set) var suggested: Set<String> = []
    /// As the member wants it, and as the API last said it.
    private(set) var chosen: Set<String> = []
    private var said: Set<String> = []
    private var isSending = false
    private(set) var failure: Failure?

    init(item: String, library: Library) {
        self.item = library.kept.real(item)
        self.library = library
    }

    func load() async {
        do {
            async let asked = library.api.collections(for: item)
            let now = try await library.api.collections(of: item)
            let list = try await asked
            said = Set(now.collectionIds)
            chosen = said
            suggested = Set(list.suggested)
            let all = list.collections.map(\.plain)
            // The suggested ones first, in the Librarian's order.
            collections =
                list.suggested.compactMap { id in all.first { $0.id == id } }
                + all.filter { !suggested.contains($0.id) }
            failure = nil
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
    }

    func toggle(_ id: String) async {
        if chosen.remove(id) == nil { chosen.insert(id) }
        await send()
    }

    /// Puts the item in the Collection of this name, which is made when there is none.
    func add(_ name: String) async -> Bool {
        failure = nil
        do {
            let made = try await library.api.makeCollection(name)
            if collections?.contains(where: { $0.id == made.id }) != true {
                collections = [made] + (collections ?? [])
            }
            chosen.insert(made.id)
            await send()
            return failure == nil
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
        return false
    }

    /// One after the other, each with all of what is wanted by then.
    private func send() async {
        guard !isSending else { return }
        isSending = true
        defer { isSending = false }
        failure = nil
        while chosen != said {
            let asked = chosen
            do {
                said = Set(try await library.api.put(item, in: asked.sorted()).collectionIds)
                if chosen == asked { chosen = said }
            } catch let failure as Failure {
                chosen = said
                self.failure = failure
            } catch {
                chosen = said
            }
        }
    }
}

extension ListedCollection {
    fileprivate var plain: LibraryCollection {
        LibraryCollection(
            id: id, name: name, notForPublication: notForPublication, createdAt: createdAt,
            updatedAt: updatedAt)
    }
}

/// The Collections of an item: a press puts it in one or takes it out, and the field finds one by
/// its name or makes it.
struct CollectionsSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var model: ItemCollectionsModel
    @State private var words = ""

    init(item: String, library: Library) {
        _model = State(wrappedValue: ItemCollectionsModel(item: item, library: library))
    }

    var body: some View {
        NavigationStack {
            Loaded(thing: model.collections, failure: model.failure, load: model.load) { all in
                List {
                    if let failure = model.failure {
                        Text(failure.words).font(.label).foregroundStyle(Ink.danger).paperRow()
                    }
                    if !name.isEmpty, !all.contains(where: { isNamed($0) }) {
                        Button("New Collection “\(name)”", systemImage: "plus") {
                            Task { if await model.add(name) { words = "" } }
                        }
                        .font(.label)
                        .foregroundStyle(Ink.link)
                        .paperRow()
                    }
                    ForEach(all.filter { name.isEmpty || $0.name.localizedStandardContains(name) }) {
                        row($0)
                    }
                }
                .listStyle(.plain)
                .onPaper()
                .overlay {
                    if all.isEmpty, name.isEmpty {
                        NothingHere(
                            title: "No Collections yet", words: "Name one above to put this in it.")
                    }
                }
            }
            .searchable(
                text: $words, placement: .navigationBarDrawer(displayMode: .always),
                prompt: "Find or name a Collection")
            .navigationTitle("Collections")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", role: .close) { dismiss() }.barSign()
                }
            }
        }
        .partSheet()
        .task { await model.load() }
    }

    private var name: String { String(words.trimmed.prefix(100)) }

    private func isNamed(_ collection: LibraryCollection) -> Bool {
        collection.name.compare(name, options: .caseInsensitive) == .orderedSame
    }

    private func row(_ collection: LibraryCollection) -> some View {
        let isIn = model.chosen.contains(collection.id)
        return Button {
            Task { await model.toggle(collection.id) }
        } label: {
            HStack(spacing: 10) {
                Text(collection.name).font(.rowTitle).foregroundStyle(Ink.ink)
                if !isIn, model.suggested.contains(collection.id) {
                    Text("suggested").font(.meta).foregroundStyle(Ink.inkMuted)
                }
                Spacer(minLength: 0)
                if isIn { Image(systemName: "checkmark").foregroundStyle(Ink.ink).fontWeight(.bold) }
            }
            .frame(minHeight: 28)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isIn ? .isSelected : [])
        .paperRow()
    }
}
