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
}

/// One view's list, as much of it as was scrolled to.
@Observable
final class ShelfModel {
    static let page = 50

    let view: LibraryView
    private(set) var items: [Item] = []
    private(set) var upNext: [UpNextEntry] = []
    private(set) var hasMore = false

    init(_ view: LibraryView) { self.view = view }

    var isProcessing: Bool { items.contains(where: \.isProcessing) }

    /// Reads the list again from the phone, as long as it was, so nothing the member scrolled to
    /// goes away.
    func read(_ kept: Kept) { read(kept, max(items.count, Self.page)) }

    func more(_ kept: Kept) { read(kept, items.count + Self.page) }

    private func read(_ kept: Kept, _ length: Int) {
        let found = kept.items(view.shelf, limit: length + 1)
        items = Array(found.prefix(length))
        hasMore = found.count > length
        if view == .reading { upNext = kept.upNext }
    }
}

struct LibraryScreen: View {
    let shelves: [LibraryView]

    @Environment(AppModel.self) private var app
    @State private var view: LibraryView
    @State private var models: [LibraryView: ShelfModel]
    @State private var path = LibraryScreen.first

    init(shelves: [LibraryView]) {
        self.shelves = shelves
        _view = State(initialValue: shelves[0])
        _models = State(
            initialValue: Dictionary(uniqueKeysWithValues: shelves.map { ($0, ShelfModel($0)) }))
    }

    /// The tests and the pictures open the app on an item: `-item p1`.
    private static var first: [String] {
        #if DEBUG
            if let item = UserDefaults.standard.string(forKey: "item") { return [item] }
        #endif
        return []
    }

    private var model: ShelfModel { models[view]! }

    var body: some View {
        NavigationStack(path: $path) {
            ShelfList(model: model, header: picker)
                .navigationTitle(shelves[0].words)
                .toolbar { LibraryToolbar() }
                .navigationDestination(for: String.self) { ItemScreen(id: $0) }
        }
        // Read again when the library changed, and when the member comes to another view.
        .onChange(of: Asked(view: view, changes: app.changes), initial: true) {
            model.read(app.library.kept)
        }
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
            Button("Account", systemImage: "person") { app.showsAccount = true }
                .barSign()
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
    /// The item whose Collections are chosen.
    @State private var filed: Item?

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
                    .onAppear { model.more(app.library.kept) }
            }
        }
        .listStyle(.plain)
        .onPaper()
        .refreshable { await app.library.refresh() }
        .overlay { state }
        .sheet(item: $filed) { CollectionsSheet(item: $0.id, library: app.library) }
        .task(id: model.isProcessing) {
            while model.isProcessing, (try? await Task.sleep(for: processingPoll)) != nil {
                await app.library.sync()
            }
        }
    }

    /// The one state a list shows while it has no rows.
    @ViewBuilder private var state: some View {
        if model.items.isEmpty {
            if app.library.isWhole {
                ContentUnavailableView {
                    Text(model.view == .reading ? "Nothing to read" : "Nothing here").font(.heading)
                } description: {
                    Text(model.view.empty).font(.label)
                }
                .foregroundStyle(Ink.ink)
            } else if let failure = app.library.failure {
                FailureView(failure: failure) { await app.library.refresh() }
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
            Button("Collections…", systemImage: "square.stack") { filed = item }
            if let url = URL(string: item.url), !item.isUpload {
                ShareLink(item: url)
                Link(destination: url) { Label("Open the original", systemImage: "safari") }
            }
            Button("Delete", systemImage: "trash", role: .destructive) {
                app.delete(item)
            }
        }
    }

    private func button(_ item: Item, _ move: Move) -> some View {
        Button(move.words, systemImage: move.symbol) {
            app.move(item, to: move.shelf)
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
    var width: CGFloat = 48

    var body: some View {
        Capsule()
            .strokeBorder(Ink.inkLine, lineWidth: 1)
            .background(alignment: .leading) {
                Capsule().fill(Ink.inkLine).frame(width: width * fraction)
            }
            .frame(width: width, height: 7)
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
