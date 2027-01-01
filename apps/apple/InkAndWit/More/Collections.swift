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

    func rename(_ id: String, to name: String) async throws {
        _ = try await library.api.rename(collection: id, to: name)
        await load()
    }

    func keep(_ id: String, fromPublication kept: Bool) async throws {
        _ = try await library.api.keep(collection: id, fromPublication: kept)
        await load()
    }

    func remove(_ id: String) async throws {
        try await library.api.removeCollection(id)
        library.kept.forget("collection:\(id)")
        await load()
    }
}

/// What the member is asked about a Collection, in the list of them and on its own page.
@Observable
final class CollectionQuestion {
    var isRenaming = false
    var isRemoving = false
    var name = ""
    private(set) var collection: LibraryCollection?

    func rename(_ collection: LibraryCollection) {
        self.collection = collection
        name = collection.name
        isRenaming = true
    }

    func remove(_ collection: LibraryCollection) {
        self.collection = collection
        isRemoving = true
    }
}

/// A Collection's menu, the same in the list of them and on its own page.
private struct CollectionMenu: View {
    let collection: LibraryCollection
    let question: CollectionQuestion
    let keep: (Bool) -> Void

    var body: some View {
        Button("Rename…", systemImage: "pencil") { question.rename(collection) }
        // The Publicist never uses what is in it.
        Toggle(
            "Not for publication", systemImage: "eye.slash",
            isOn: Binding(get: { collection.notForPublication }, set: { keep($0) }))
        Button("Remove Collection", systemImage: "trash", role: .destructive) {
            question.remove(collection)
        }
    }
}

private struct CollectionQuestions: ViewModifier {
    @Bindable var question: CollectionQuestion
    let rename: (LibraryCollection, String) -> Void
    let remove: (LibraryCollection) -> Void

    func body(content: Content) -> some View {
        content
            .alert(
                "Rename Collection", isPresented: $question.isRenaming,
                presenting: question.collection
            ) { collection in
                TextField("Name", text: $question.name)
                Button("Rename") {
                    let name = String(question.name.trimmed.prefix(100))
                    if !name.isEmpty, name != collection.name { rename(collection, name) }
                }
                Button("Cancel", role: .cancel) {}
            }
            .alert(
                "Remove “\(question.collection?.name ?? "")”?", isPresented: $question.isRemoving,
                presenting: question.collection
            ) { collection in
                Button("Remove Collection", role: .destructive) { remove(collection) }
                Button("Cancel", role: .cancel) {}
            } message: { _ in
                Text("Its items stay in the library.")
            }
    }
}

/// Said once a Collection is gone.
private let removedWords = "Collection removed. Its items are still in the library."

struct CollectionsScreen: View {
    @Environment(AppModel.self) private var app

    var body: some View { CollectionsPage(library: app.library) }
}

private struct CollectionsPage: View {
    @Environment(AppModel.self) private var app
    @State private var model: CollectionsModel
    @State private var isNaming = false
    @State private var name = ""
    @State private var question = CollectionQuestion()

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
                // Not a destructive role: that takes the row away before the question is answered.
                .swipeActions(allowsFullSwipe: false) {
                    Button("Remove", systemImage: "trash") { question.remove(collection.plain) }
                        .tint(Ink.danger.color)
                }
                .contextMenu {
                    CollectionMenu(collection: collection.plain, question: question) { kept in
                        act { try await model.keep(collection.id, fromPublication: kept) }
                    }
                }
                .raisedRows()
            }
            .readableRows()
            .onPaper()
            .refreshable { await model.load() }
            .overlay {
                if collections.isEmpty {
                    NothingHere(
                        title: "No Collections yet", symbol: "square.stack",
                        words:
                            "Collections are groupings you make, like playlists, and an item can be in as many as you like."
                    )
                }
            }
        }
        .navigationTitle("Collections")
        .placeTitle()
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
            Button("Create") { make() }.disabled(name.trimmed.isEmpty)
            Button("Cancel", role: .cancel) {}
        }
        .modifier(
            CollectionQuestions(
                question: question,
                rename: { collection, name in
                    act { try await model.rename(collection.id, to: name) }
                },
                remove: { collection in
                    act {
                        try await model.remove(collection.id)
                        app.notice = Notice(words: removedWords)
                    }
                }))
        // Each time it is come back to: one may have been renamed or removed meanwhile.
        .onAppear { Task { await model.load() } }
    }

    private func make() {
        let name = String(self.name.trimmed.prefix(100))
        guard !name.isEmpty else { return }
        act { try await model.make(name) }
    }

    private func act(_ change: @escaping () async throws -> Void) {
        Task {
            do { try await change() } catch { app.say(error) }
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
        read()
    }

    /// As the phone has them now, which knows a move or a deletion the API was not told of yet.
    private(set) var items: [Item] = []
    /// Those the phone has held since this was opened: one it holds no more was deleted.
    private var held: Set<String> = []

    func read() {
        items = (detail?.items ?? []).compactMap { item in
            if let now = library.kept.item(item.id) {
                held.insert(item.id)
                return now
            }
            return held.contains(item.id) ? nil : item
        }
    }

    func load() async {
        do {
            detail = try await library.read("collection:\(id)") {
                try await library.api.collection(id)
            }
            read()
            failure = nil
        } catch let failure as Failure {
            self.failure = failure
            if failure.status == 404 {
                detail = nil
                read()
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
    @State private var question = CollectionQuestion()
    /// The item whose Collections are chosen.
    @State private var filed: Item?

    init(id: String, library: Library) {
        _model = State(wrappedValue: CollectionModel(id: id, library: library))
    }

    var body: some View {
        Loaded(thing: model.detail, failure: model.failure, load: model.load) { detail in
            List {
                Section {
                    ForEach(model.items) { item in
                        NavigationLink(value: LibraryPlace.item(item.id)) {
                            ItemRow(item: item, showsShelf: item.shelf != .reading)
                        }
                        .swipeActions(edge: .trailing) {
                            Button("Take out", systemImage: "minus.circle") {
                                act { try await model.remove(item) }
                            }
                            .tint(Ink.inkMuted.color)
                        }
                        .modifier(ItemMenu(item: item) { filed = $0 })
                    }
                } header: {
                    GroupName(line(model.items.count, detail.collection.notForPublication))
                }
                .raisedRows()
            }
            .readableRows()
            .onPaper()
            .refreshable { await model.load() }
            .overlay {
                if model.items.isEmpty {
                    NothingHere(
                        title: "Nothing in it yet", symbol: "square.stack",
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
        .modifier(
            CollectionQuestions(
                question: question,
                rename: { _, name in act { try await model.rename(to: name) } },
                remove: { _ in
                    act {
                        try await model.remove()
                        app.notice = Notice(words: removedWords)
                        dismiss()
                    }
                }))
        // It can have been taken out of this one there.
        .sheet(item: $filed, onDismiss: { Task { await model.load() } }) {
            CollectionsSheet(item: $0.id, library: app.library)
        }
        .onChange(of: app.changes) { model.read() }
        .task { await model.load() }
    }

    private func menu(_ collection: LibraryCollection) -> some View {
        Menu("More", systemImage: "ellipsis") {
            CollectionMenu(collection: collection, question: question) { kept in
                act { try await model.keep(fromPublication: kept) }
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
                        Text(failure.words).foregroundStyle(Ink.danger).raisedRows()
                    }
                    if !name.isEmpty, !all.contains(where: { isNamed($0) }) {
                        Button("New Collection “\(name)”", systemImage: "plus") {
                            Task { if await model.add(name) { words = "" } }
                        }
                        .raisedRows()
                    }
                    ForEach(all.filter { name.isEmpty || $0.name.localizedStandardContains(name) }) {
                        row($0)
                    }
                }
                .onPaper()
                .overlay {
                    if all.isEmpty, name.isEmpty {
                        NothingHere(
                            title: "No Collections yet", symbol: "square.stack",
                            words: "Name one above to put this in it.")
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
                    Button("Close", systemImage: "xmark", role: .close) { dismiss() }
                        .barSign().keyboardShortcut(.cancelAction)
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
                if isIn { Image(systemName: "checkmark") }
            }
        }
        .accessibilityAddTraits(isIn ? .isSelected : [])
        .raisedRows()
    }
}
