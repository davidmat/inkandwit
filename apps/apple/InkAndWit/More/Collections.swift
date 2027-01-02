import SwiftUI

/// "4 items", as a Collection says what it holds.
private func holds(_ count: Int) -> String { itemsWords(count) }

private func line(_ count: Int, _ isKept: Bool) -> String {
    [holds(count), isKept ? String(localized: "Not for publication") : nil].compactMap { $0 }.joined(
        separator: " · ")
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
private let removedWords = String(localized: "Collection removed. Its items are still in the library.")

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
                        act { try app.library.keep(collection.plain, fromPublication: kept) }
                    }
                }
                .raisedRows()
            }
            .readableRows()
            .onPaper()
            .refreshable { await app.library.refresh() }
            .overlay {
                if collections.isEmpty {
                    NothingHere(
                        title: String(localized: "No Collections yet"), symbol: "square.stack",
                        words:
                            String(
                                localized:
                                    "Collections are groupings you make, like playlists, and an item can be in as many as you like."
                            )
                    )
                }
            }
        }
        .placeTitle(String(localized: "Collections"))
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
                    act { try app.library.rename(collection, to: name) }
                },
                remove: { collection in
                    act {
                        try app.library.remove(collection)
                        app.notice = Notice(words: removedWords)
                    }
                })
        )
        .onChange(of: app.changes) { model.read() }
        .task { await model.load() }
    }

    private func make() {
        let name = String(self.name.trimmed.prefix(100))
        guard !name.isEmpty else { return }
        act { try app.library.makeCollection(name) }
    }

    private func act(_ change: () throws -> Void) {
        do { try change() } catch { app.say(error) }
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
        Loaded(thing: model.collection, failure: model.failure, load: model.load) { collection in
            List {
                Section {
                    ForEach(model.items) { item in
                        NavigationLink(value: LibraryPlace.item(item.id)) {
                            ItemRow(item: item, showsShelf: item.shelf != .reading)
                        }
                        .swipeActions(edge: .trailing) {
                            Button("Take out", systemImage: "minus.circle") {
                                takeOut(item)
                            }
                            .tint(Ink.inkMuted.color)
                        }
                        .modifier(ItemMenu(item: item) { filed = $0 })
                    }
                } header: {
                    GroupName(line(model.items.count, collection.notForPublication))
                }
                .raisedRows()
            }
            .readableRows()
            .onPaper()
            .refreshable { await app.library.refresh() }
            .overlay {
                if model.items.isEmpty {
                    NothingHere(
                        title: String(localized: "Nothing in it yet"), symbol: "square.stack",
                        words: String(
                            localized:
                                "Hold an item in a list, or open its More menu, and choose Collections."))
                }
            }
        }
        .navigationTitle(model.collection?.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let collection = model.collection {
                ToolbarItem(placement: .topBarTrailing) { menu(collection).barSign() }
            }
        }
        .modifier(
            CollectionQuestions(
                question: question,
                rename: { collection, name in act { try app.library.rename(collection, to: name) } },
                remove: { _ in
                    act {
                        try model.remove()
                        app.notice = Notice(words: removedWords)
                        dismiss()
                    }
                })
        )
        .sheet(item: $filed) {
            CollectionsSheet(item: $0.id, library: app.library)
        }
        .onChange(of: app.changes) { model.read() }
        .task { await model.load() }
    }

    private func menu(_ collection: LibraryCollection) -> some View {
        Menu("More", systemImage: "ellipsis") {
            CollectionMenu(collection: collection, question: question) { kept in
                act { try app.library.keep(collection, fromPublication: kept) }
            }
        }
    }

    private func takeOut(_ item: Item) {
        act {
            let undo = try model.takeOut(item)
            app.notice = Notice(
                words: String(localized: "Taken out of the Collection."), act: String(localized: "Take Out"),
                undo: undo)
        }
    }

    private func act(_ change: () throws -> Void) {
        do { try change() } catch { app.say(error) }
    }
}

/// The Collections of an item: a press puts it in one or takes it out, and the field finds one by
/// its name or makes it.
struct CollectionsSheet: View {
    @Environment(AppModel.self) private var app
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
                    if !name.isEmpty, !all.contains(where: { $0.isNamed(name) }) {
                        Button("New Collection “\(name)”", systemImage: "plus") {
                            if model.add(name) { words = "" }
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
                            title: String(localized: "No Collections yet"), symbol: "square.stack",
                            words: String(localized: "Name one above to put this in it."))
                    }
                }
            }
            .searchable(
                text: $words, placement: .navigationBarDrawer(displayMode: .always),
                prompt: "Find or name a Collection"
            )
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
        .onChange(of: app.changes) { model.read() }
        .task { await model.load() }
    }

    private var name: String { String(words.trimmed.prefix(100)) }

    private func row(_ collection: LibraryCollection) -> some View {
        let isIn = model.chosen.contains(collection.id)
        return Button {
            model.toggle(collection)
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
