import SwiftUI

/// The Library's views (decision 850): Reading with Stacks and All beside it, and Reference.
enum LibraryView: String, CaseIterable, Identifiable {
    case reading, stacks, all, reference

    var id: Self { self }
    var words: String { self == .all ? "All" : shelf?.words ?? "" }
    var shelf: Shelf? {
        switch self {
        case .reading: .reading
        case .stacks: .stacks
        case .reference: .reference
        case .all: nil
        }
    }

    /// What an empty shelf says, on a device where nothing is dropped (decision 911).
    var empty: String {
        switch self {
        case .reading: "What you mean to read, watch or listen to lands here."
        case .stacks: "What you archive, or leave untouched for 30 days, is kept here and stays searchable."
        case .reference: "Repos, tools and pages you use rather than read go here."
        case .all: "Nothing saved yet."
        }
    }

    func holds(_ item: Item) -> Bool { shelf == nil || item.shelf == shelf }
}

/// One view's list, page by page.
@Observable
final class ShelfModel {
    let view: LibraryView
    private(set) var items: [Item] = []
    private(set) var upNext: [UpNextEntry] = []
    private(set) var isLoaded = false
    private(set) var failure: Failure?
    private var next: String?
    private var isLoadingMore = false
    /// Goes up with each load, so an answer to an older one changes nothing.
    private var load = 0

    init(_ view: LibraryView) { self.view = view }

    var hasMore: Bool { next != nil }
    var isProcessing: Bool { items.contains(where: \.isProcessing) }

    /// Reads the list again from its start, as long as it was, so nothing the member scrolled to
    /// goes away.
    func refresh(_ api: API) async {
        load += 1
        let mine = load
        let wanted = items.count
        async let suggested = view == .reading ? try? api.upNext() : nil
        do {
            var page = try await api.items(shelf: view.shelf)
            var found = page.items
            while found.count < wanted, let before = page.next {
                page = try await api.items(shelf: view.shelf, before: before)
                found += page.items
            }
            let entries = await suggested?.entries
            guard mine == load else { return }
            items = found
            next = page.next
            if let entries { upNext = entries }
            failure = nil
            isLoaded = true
        } catch let error as Failure where mine == load {
            failure = error
        } catch {}
    }

    func more(_ api: API) async {
        guard let before = next, !isLoadingMore else { return }
        isLoadingMore = true
        defer { isLoadingMore = false }
        let mine = load
        guard let page = try? await api.items(shelf: view.shelf, before: before), mine == load
        else { return }
        let known = Set(items.map(\.id))
        items += page.items.filter { !known.contains($0.id) }
        next = page.next
    }

    /// Takes an item that was moved off the list at once; the list is read again after.
    func moved(_ item: Item, to shelf: Shelf) {
        guard let at = items.firstIndex(where: { $0.id == item.id }) else { return }
        items[at].shelf = shelf
        if !view.holds(items[at]) { remove(item) }
    }

    func remove(_ item: Item) {
        items.removeAll { $0.id == item.id }
        upNext.removeAll { $0.item.id == item.id }
    }
}

struct LibraryScreen: View {
    let shelves: [LibraryView]

    @Environment(AppModel.self) private var app
    @State private var view: LibraryView
    @State private var models: [LibraryView: ShelfModel]
    @State private var path: [String] = []

    init(shelves: [LibraryView]) {
        self.shelves = shelves
        _view = State(initialValue: shelves[0])
        _models = State(
            initialValue: Dictionary(uniqueKeysWithValues: shelves.map { ($0, ShelfModel($0)) }))
    }

    private var model: ShelfModel { models[view]! }

    var body: some View {
        NavigationStack(path: $path) {
            ShelfList(model: model, header: picker)
                .navigationTitle(shelves[0].words)
                .toolbar { LibraryToolbar() }
                .navigationDestination(for: String.self) { ItemScreen(id: $0) }
        }
        // Read again when the Library changed, and when the member comes to another view.
        .task(id: Asked(view: view, changes: app.changes)) { await model.refresh(app.api) }
    }

    private struct Asked: Hashable {
        var view: LibraryView
        var changes: Int
    }

    @ViewBuilder private var picker: some View {
        if shelves.count > 1 {
            Picker("Shelf", selection: $view) {
                ForEach(shelves) { Text($0.words).tag($0) }
            }
            .pickerStyle(.segmented)
        }
    }
}

struct LibraryToolbar: ToolbarContent {
    @Environment(AppModel.self) private var app

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button("Account", systemImage: "person.crop.circle") { app.showsAccount = true }
        }
        ToolbarItem(placement: .topBarTrailing) {
            // The one pink button of the app (decision 794).
            Button {
                app.isAdding = true
            } label: {
                Image(systemName: "plus").foregroundStyle(Ink.onPink).fontWeight(.bold)
            }
            .buttonStyle(.glassProminent)
            .tint(Ink.pink.color)
            .accessibilityLabel("Add")
        }
    }
}

/// How often a list with an item that is still being read is read again.
private let processingPoll = Duration.seconds(3)

struct ShelfList<Header: View>: View {
    let model: ShelfModel
    let header: Header

    @Environment(AppModel.self) private var app

    var body: some View {
        List {
            Group {
                header
                    .listRowInsets(EdgeInsets(top: 4, leading: Theme.margin, bottom: 12, trailing: Theme.margin))
                if !model.upNext.isEmpty {
                    UpNextStrip(entries: model.upNext)
                        .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 12, trailing: 0))
                }
            }
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
            ForEach(model.items) { item in
                row(item)
            }
            if model.hasMore {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                    .id(model.items.count)
                    .task { await model.more(app.api) }
            }
        }
        .listStyle(.plain)
        .onPaper()
        .refreshable { await model.refresh(app.api) }
        .overlay { state }
        .task(id: model.isProcessing) {
            while model.isProcessing, (try? await Task.sleep(for: processingPoll)) != nil {
                await model.refresh(app.api)
            }
        }
    }

    /// The one state a list shows while it has no rows.
    @ViewBuilder private var state: some View {
        if model.items.isEmpty {
            if let failure = model.failure {
                FailureView(failure: failure) { await model.refresh(app.api) }
            } else if model.isLoaded {
                ContentUnavailableView {
                    Text(model.view == .reading ? "Nothing to read" : "Nothing here").font(.heading)
                } description: {
                    Text(model.view.empty).font(.label)
                }
                .foregroundStyle(Ink.ink)
            } else {
                ProgressView("Loading…").font(.meta)
            }
        }
    }

    private func row(_ item: Item) -> some View {
        NavigationLink(value: item.id) {
            ItemRow(item: item, showsShelf: model.view == .all)
        }
        .navigationLinkIndicatorVisibility(.hidden)
        .listRowBackground(Color.clear)
        .listRowSeparatorTint(Ink.hairline.color)
        .listRowInsets(EdgeInsets(top: 12, leading: Theme.margin, bottom: 12, trailing: Theme.margin))
        .swipeActions(edge: .leading) {
            if let move = item.shelf.moves.first { button(item, move).tint(Ink.action.color) }
        }
        .swipeActions(edge: .trailing) {
            if item.shelf.moves.contains(.archive) {
                button(item, .archive).tint(Ink.inkMuted.color)
            }
        }
        .contextMenu {
            ForEach(item.shelf.moves) { button(item, $0) }
            if let url = URL(string: item.url), !item.isUpload {
                ShareLink(item: url)
                Link(destination: url) { Label("Open the original", systemImage: "safari") }
            }
            Button("Delete", systemImage: "trash", role: .destructive) {
                Task { if await app.delete(item) { model.remove(item) } }
            }
        }
    }

    private func button(_ item: Item, _ move: Move) -> some View {
        Button(move.words, systemImage: move.symbol) {
            Task {
                if await app.move(item, to: move.shelf) != nil { model.moved(item, to: move.shelf) }
            }
        }
    }
}

struct ItemRow: View {
    let item: Item
    var showsShelf = false

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(item.name)
                .font(.rowTitle)
                .foregroundStyle(Ink.ink)
                .lineLimit(3)
            HStack(spacing: 10) {
                Text(item.meta(showsShelf: showsShelf))
                    .font(.meta)
                    .foregroundStyle(item.status == .failed ? Ink.danger : Ink.inkMuted)
                    .lineLimit(2)
                if let progress = item.shownProgress { ProgressLine(fraction: progress) }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

struct ProgressLine: View {
    let fraction: Double

    var body: some View {
        Capsule()
            .strokeBorder(Ink.inkLine, lineWidth: 1)
            .background(alignment: .leading) {
                Capsule().fill(Ink.inkLine).frame(width: 48 * fraction)
            }
            .frame(width: 48, height: 7)
            .clipShape(Capsule())
            .accessibilityLabel("Read \(Int(fraction * 100)) percent")
    }
}

/// The five items to read next, each with the reason it is there: a strip of cards on a phone.
struct UpNextStrip: View {
    let entries: [UpNextEntry]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Up next")
                .font(.heading)
                .foregroundStyle(Ink.ink)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, Theme.margin)
            ScrollView(.horizontal) {
                HStack(spacing: 14) {
                    ForEach(entries, id: \.rank) { entry in
                        NavigationLink(value: entry.item.id) { card(entry) }
                            .buttonStyle(.plain)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, Theme.margin)
                // Room for the first card's offset.
                .padding(.bottom, 8)
            }
            .scrollIndicators(.hidden)
        }
    }

    private func card(_ entry: UpNextEntry) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(entry.item.name).font(.rowTitle).foregroundStyle(Ink.ink).lineLimit(3)
            Text(entry.reason).font(.meta).foregroundStyle(Ink.inkMuted).lineLimit(3)
            Spacer(minLength: 0)
        }
        .multilineTextAlignment(.leading)
        .padding(14)
        .frame(width: 250, alignment: .leading)
        .frame(maxHeight: .infinity, alignment: .top)
        .risoCard(focal: entry.rank == 1)
        .accessibilityElement(children: .combine)
    }
}
