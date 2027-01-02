import SwiftUI

/// The Library's views (decisions 850 and 1125): Reading has what is unread, what was read, the
/// Archive and all of it, and Reference is a place of its own.
enum LibraryView: String, CaseIterable, Identifiable {
    case reading, done, stacks, all, reference

    var id: Self { self }
    var words: String { self == .all ? String(localized: "All") : shelf?.words ?? "" }
    var shelf: Shelf? {
        switch self {
        case .reading: .reading
        case .done: .done
        case .stacks: .stacks
        case .reference: .reference
        case .all: nil
        }
    }

    /// What an empty shelf says, on a device where nothing is dropped (decision 911).
    var empty: String {
        switch self {
        case .reading: String(localized: "What you mean to read, watch or listen to lands here.")
        case .done: String(localized: "What you mark as read is kept here.")
        case .stacks:
            String(
                localized:
                    "What you archive, or leave untouched for 30 days, is kept here and stays searchable.")
        case .reference: String(localized: "Repos, tools and pages you use rather than read go here.")
        case .all: String(localized: "Everything you save is listed here.")
        }
    }

    var emptyTitle: String {
        switch self {
        case .reading: String(localized: "Nothing to read")
        case .done: String(localized: "Nothing read yet")
        case .stacks: String(localized: "Nothing archived")
        case .reference: String(localized: "Nothing kept as reference")
        case .all: String(localized: "Nothing saved yet")
        }
    }

    var symbol: String {
        switch self {
        case .reading: "book"
        case .done: "checkmark.circle"
        case .stacks: "archivebox"
        case .reference: "books.vertical"
        case .all: "tray"
        }
    }

    /// Whether what is saved can land here at once. The other views fill from this one.
    var takesNew: Bool { self == .reading || self == .reference || self == .all }
}

/// One view's list, as much of it as was scrolled to.
@Observable
final class ShelfModel {
    static let page = 50

    let view: LibraryView
    private(set) var items: [Item] = []
    private(set) var upNext: [UpNextEntry] = []
    private(set) var hasMore = false
    /// The library holds nothing at all: a new member's.
    private(set) var isNew = false
    /// The one kind of thing that is listed, and the order; each view keeps its own.
    private(set) var type: ItemType?
    private(set) var isOldestFirst = false

    init(_ view: LibraryView) { self.view = view }

    /// The items that are still being read by the API.
    var processing: [String] { items.filter(\.isProcessing).map(\.id) }

    /// Whether the end of what was read is near, so that the next rows are there before it is.
    func isNearEnd(_ item: Item) -> Bool {
        hasMore && items.suffix(15).contains { $0.id == item.id }
    }

    /// Reads the list again from the phone, as long as it was, so nothing the member scrolled to
    /// goes away.
    func read(_ kept: Kept) { read(kept, max(items.count, Self.page)) }

    /// Lists one kind of thing, or the oldest save first. Another list opens at its beginning.
    func arrange(type: ItemType?, oldestFirst: Bool, _ kept: Kept) {
        self.type = type
        isOldestFirst = oldestFirst
        read(kept, Self.page)
    }

    var isArranged: Bool { type != nil || isOldestFirst }

    /// What the list says of itself when it is not as it was.
    var arrangement: String {
        [
            type.map { String(localized: "Filtered by: \($0.plural)") },
            isOldestFirst ? String(localized: "Oldest first") : nil,
        ]
        .compactMap { $0 }.joined(separator: " · ")
    }

    func more(_ kept: Kept) { read(kept, items.count + Self.page) }

    private func read(_ kept: Kept, _ length: Int) {
        let found = kept.items(
            view.shelf, type: type, oldestFirst: isOldestFirst, limit: length + 1)
        items = Array(found.prefix(length))
        hasMore = found.count > length
        if view == .reading {
            // It is of every kind, and the list says it is of one.
            upNext = type == nil ? kept.upNext : []
            isNew = items.isEmpty && kept.isNew
        }
    }
}

struct LibraryScreen: View {
    let shelves: [LibraryView]

    @Environment(AppModel.self) private var app
    @Environment(\.hasRoom) private var hasRoom
    @State private var view: LibraryView
    @State private var models: [LibraryView: ShelfModel]
    /// The items that are picked, while several are.
    @State private var picked: Set<String>?

    init(shelves: [LibraryView]) {
        self.shelves = shelves
        _view = State(initialValue: shelves[0])
        _models = State(
            initialValue: Dictionary(uniqueKeysWithValues: shelves.map { ($0, ShelfModel($0)) }))
    }

    private var tab: Standing.Tab { shelves[0] == .reference ? .reference : .reading }
    private var model: ShelfModel { models[view]! }

    var body: some View {
        @Bindable var standing = app.standing
        Group {
            if ThisDevice.isPad {
                Columns(tab: tab, nothing: (String(localized: "Choose something to read"), "book")) {
                    shelf
                } place: {
                    opened($0)
                }
            } else {
                NavigationStack(path: $standing[tab]) {
                    shelf.navigationDestination(for: LibraryPlace.self) { opened($0) }
                }
            }
        }
        // Led somewhere from outside the app, nobody picks items any more.
        .onChange(of: app.standing[tab]) { _, open in
            if !open.isEmpty, !hasRoom { picked = nil }
        }
        .onChange(of: app.standing.home) {
            guard tab == .reading else { return }
            picked = nil
            view = shelves[0]
        }
        // Read again when the library changed, and when the member comes to another view.
        .onChange(of: Asked(view: view, changes: app.changes), initial: true) {
            model.read(app.library.kept)
        }
    }

    private var shelf: some View {
        list
            .reportsBars()
            .navigationTitle(title)
            .tabTitle(isInline: picked != nil, hasSwitch: shelves.count > 1)
            .toolbar {
                if picked == nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        ListOptions(model: model) { picked = [] }
                    }
                    LibraryToolbar()
                } else {
                    PickedToolbar(view: view, model: model, picked: $picked)
                }
            }
            .putsTabBarAway(picked != nil)
            .keys(keys, follows: picked)
    }

    @ViewBuilder private func opened(_ place: LibraryPlace) -> some View {
        if case .item(let id, let highlight) = place {
            ItemScreen(id: id, highlight: highlight, order: model)
        } else {
            place.screen
        }
    }

    private var keys: [Key: Keys.Act] {
        var keys: [Key: Keys.Act] = [
            .refresh: .init { Task { await app.library.refresh() } },
            .select: .init(
                words: picked == nil ? nil : String(localized: "Stop Selecting"), isOn: !model.items.isEmpty
            ) {
                picked = picked == nil ? [] : nil
            },
            .order: .init(words: model.isOldestFirst ? String(localized: "Newest First") : nil) {
                model.arrange(
                    type: model.type, oldestFirst: !model.isOldestFirst, app.library.kept)
            },
        ]
        if shelves.count > 1, picked == nil {
            for (key, shelf) in zip(Key.views, shelves) {
                keys[key] = .init(words: shelf.words, isOn: shelf != view) { view = shelf }
            }
        }
        return keys
    }

    @ViewBuilder private var list: some View {
        if shelves.count > 1 {
            // A list of its own for each view, so that each opens at its top.
            ShelfList(model: model, tab: tab, picked: $picked)
                .id(view)
                .switchBar { picker.disabled(picked != nil) }
        } else {
            ShelfList(model: model, tab: tab, picked: $picked)
        }
    }

    private var title: String {
        guard let picked else {
            return shelves[0] == .reference ? String(localized: "Reference") : String(localized: "Reading")
        }
        let count = model.items.count(where: { picked.contains($0.id) })
        return count == 0 ? String(localized: "Select items") : String(localized: "\(count) selected")
    }

    private struct Asked: Hashable {
        var view: LibraryView
        var changes: Int
    }

    private var picker: some View {
        Picker("Shelf", selection: $view) {
            ForEach(shelves) { Text($0.words).tag($0) }
        }
    }
}

/// What a list shows and in which order, and the way to pick several: one menu, as in Files, since
/// a bar with the account and Add beside it has room for no more.
private struct ListOptions: View {
    let model: ShelfModel
    let select: () -> Void

    @Environment(AppModel.self) private var app

    var body: some View {
        Menu {
            Button("Select", systemImage: "checkmark.circle", action: select)
                .disabled(model.items.isEmpty)
            Picker("Order", selection: order) {
                Text("Newest first").tag(false)
                Text("Oldest first").tag(true)
            }
            .pickerStyle(.inline)
            Picker("Kind", systemImage: "line.3.horizontal.decrease", selection: type) {
                Text("Any kind").tag(ItemType?.none)
                ForEach(ItemType.kinds, id: \.self) { Text($0.plural).tag(Optional($0)) }
            }
            .pickerStyle(.menu)
        } label: {
            Label("List options", systemImage: model.isArranged ? "line.3.horizontal.decrease" : "ellipsis")
        }
        .barSign()
    }

    private var order: Binding<Bool> {
        Binding {
            model.isOldestFirst
        } set: {
            model.arrange(type: model.type, oldestFirst: $0, app.library.kept)
        }
    }

    private var type: Binding<ItemType?> {
        Binding {
            model.type
        } set: {
            model.arrange(type: $0, oldestFirst: model.isOldestFirst, app.library.kept)
        }
    }
}

/// What can be done with the items that are picked: the two moves a swipe makes as well, and the
/// others in a menu.
private struct PickedToolbar: ToolbarContent {
    let view: LibraryView
    let model: ShelfModel
    @Binding var picked: Set<String>?

    @Environment(AppModel.self) private var app

    private var items: [Item] { model.items.filter { picked?.contains($0.id) == true } }
    private var hasAll: Bool { !model.items.isEmpty && items.count == model.items.count }
    private var moves: [Move] { Array((view.shelf ?? .reading).moves.prefix(2)) }
    private var others: [Move] {
        [Move.done, .archive, .back, .keep].filter { move in
            move.shelf != view.shelf && !moves.contains { $0.shelf == move.shelf }
        }
    }

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button(hasAll ? "Select none" : "Select all") {
                picked = hasAll ? [] : Set(model.items.map(\.id))
            }
            .barSign()
        }
        ToolbarItem(placement: .topBarTrailing) {
            Button("Stop selecting", systemImage: "xmark") { picked = nil }.barSign()
                .keyboardShortcut(.cancelAction)
        }
        ToolbarItem(placement: .bottomBar) { button(moves.first) }
        if moves.count > 1 {
            // A flexible space between the two gives way to nothing, and their glass runs together.
            ToolbarSpacer(.fixed, placement: .bottomBar)
            ToolbarItem(placement: .bottomBar) { button(moves.last) }
        }
        ToolbarSpacer(.flexible, placement: .bottomBar)
        ToolbarItem(placement: .bottomBar) {
            Menu("More", systemImage: "ellipsis") {
                ForEach(others) { move in
                    Button(move.words, systemImage: move.symbol) { go(move) }
                }
                Button("Delete", systemImage: "trash", role: .destructive) {
                    if app.delete(items) { picked = nil }
                }
            }
            .barSign()
            .disabled(items.isEmpty)
        }
    }

    @ViewBuilder private func button(_ move: Move?) -> some View {
        if let move { Button(move.words) { go(move) }.barSign().disabled(items.isEmpty) }
    }

    private func go(_ move: Move) {
        if app.move(items, to: move.shelf) { picked = nil }
    }
}

struct LibraryToolbar: ToolbarContent {
    @Environment(AppModel.self) private var app

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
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

/// How long a list waits before it asks again for an item that is still being read: most are ready
/// within seconds, and one that waits for hours is asked for now and then.
private let processingWaits: [Duration] = [3, 3, 5, 10, 30].map { .seconds($0) }

struct ShelfList: View {
    let model: ShelfModel
    let tab: Standing.Tab
    @Binding var picked: Set<String>?

    @Environment(AppModel.self) private var app
    @Environment(\.hasRoom) private var hasRoom
    @Environment(\.opensBeside) private var opensBeside
    /// The item whose Collections are chosen.
    @State private var filed: Item?

    /// The list is told of a selection only while several are picked, so a press opens an item. Beside
    /// a text, what is chosen is the one that is open.
    private var selection: Binding<Set<String>>? {
        guard picked != nil else {
            guard opensBeside != nil else { return nil }
            return app.beside(tab, hasRoom: hasRoom) {
                .item($0)
            } several: {
                picked = $0
            }
        }
        return Binding(get: { picked ?? [] }, set: { if picked != nil { picked = $0 } })
    }

    var body: some View {
        List(selection: selection) {
            if model.isArranged {
                NarrowedRow(words: model.arrangement) {
                    model.arrange(type: nil, oldestFirst: false, app.library.kept)
                }
            }
            if !model.upNext.isEmpty {
                // One row and no section: a plain list keeps a wide gap around a section's header.
                VStack(alignment: .leading, spacing: 10) {
                    Text("Up next")
                        .font(.heading)
                        .foregroundStyle(Ink.ink)
                        .padding(.horizontal, Theme.margin)
                        .accessibilityAddTraits(.isHeader)
                    UpNextStrip(entries: model.upNext) { filed = $0 }
                }
                .paperRow()
                .listRowSeparator(.hidden)
                // It scrolls from one edge of the screen to the other.
                .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0))
                .selectionDisabled()
                .disabled(picked != nil)
                .opacity(picked == nil ? 1 : 0.4)
            }
            ForEach(model.items) { item in
                row(item)
                    .onAppear { if model.isNearEnd(item) { model.more(app.library.kept) } }
            }
            if model.hasMore {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .paperRow()
                    .listRowSeparator(.hidden)
                    .selectionDisabled()
                    .id(model.items.count)
                    .onAppear { model.more(app.library.kept) }
            }
        }
        .listStyle(.plain)
        .environment(\.editMode, .constant(picked == nil ? .inactive : .active))
        .onPaper()
        .refreshable {
            await app.library.refresh()
            // A page that was never read says why itself.
            if app.library.isWhole || !model.items.isEmpty, let failure = app.library.failure {
                app.say(failure)
            }
        }
        .sensoryFeedback(.selection, trigger: picked) { before, now in before != nil && now != nil }
        .overlay { state }
        .sheet(item: $filed) { CollectionsSheet(item: $0.id, library: app.library) }
        .task(id: model.processing) {
            var asked = 0
            while !model.processing.isEmpty {
                let wait = processingWaits[min(asked, processingWaits.count - 1)]
                guard (try? await Task.sleep(for: wait)) != nil else { return }
                asked += 1
                await app.library.sync()
            }
        }
    }

    /// The one state a list shows while it has no rows.
    @ViewBuilder private var state: some View {
        // What came back from the Archive is up next, and can be all there is.
        if model.items.isEmpty, model.upNext.isEmpty {
            if app.library.isWhole, model.isNew {
                WelcomeView()
            } else if app.library.isWhole, model.type != nil {
                NothingHere(
                    title: String(localized: "Nothing of this kind"),
                    symbol: model.type?.symbol ?? model.view.symbol,
                    words: String(localized: "Clear the filter to see everything in this view."))
            } else if app.library.isWhole {
                ContentUnavailableView {
                    Label(model.view.emptyTitle, systemImage: model.view.symbol)
                } description: {
                    Text(model.view.empty).foregroundStyle(Ink.inkMuted)
                } actions: {
                    if model.view.takesNew {
                        Button("Add a link") { app.isAdding = true }.buttonStyle(PaleButton())
                    }
                }
            } else if let failure = app.library.failure {
                FailureView(failure: failure) { await app.library.refresh() }
            } else {
                ProgressView("Loading…")
            }
        }
    }

    private func row(_ item: Item) -> some View {
        PlaceRow(place: .item(item.id)) {
            ItemRow(item: item, showsShelf: model.view == .all)
        }
        // A press picks the row then, and opens nothing.
        .navigationLinkIndicatorVisibility(picked == nil ? .automatic : .hidden)
        .openRow(item.id)
        .topLine(item.id != model.items.first?.id)
        .endLine(item.id != model.items.last?.id || model.hasMore)
        .swipeActions(edge: .leading) {
            if let move = item.shelf.moves.first { button(item, move).tint(Ink.action.color) }
        }
        .swipeActions(edge: .trailing) {
            if item.shelf.moves.contains(.archive) {
                button(item, .archive).tint(Ink.inkMuted.color)
            }
        }
        .modifier(ItemMenu(item: item) { filed = $0 })
    }

    private func button(_ item: Item, _ move: Move) -> some View {
        Button(move.words, systemImage: move.symbol) {
            app.move(item, to: move.shelf)
        }
    }
}

extension View {
    /// The line under a row of a plain list, which the last one goes without: nothing is under it.
    func endLine(_ isShown: Bool) -> some View {
        listRowSeparator(isShown ? .automatic : .hidden, edges: .bottom)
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
                .lines(item.title == nil ? 1 : 3)
            Beside(spacing: 10) {
                Text(item.meta(showsShelf: showsShelf))
                    .font(.meta)
                    .foregroundStyle(item.status == .failed ? Ink.danger : Ink.inkMuted)
                    .lines(2)
                    .fixedSize(horizontal: false, vertical: true)
                if let progress = item.shownProgress { ProgressLine(fraction: progress) }
                KeptSign(item: item)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

struct ProgressLine: View {
    let fraction: Double
    var width: CGFloat = 48

    var body: some View {
        ProgressView(value: fraction)
            .frame(width: width)
            .accessibilityLabel("Read")
    }
}

/// The five items to read next, each with the reason it is there: a strip of boxes on a phone.
struct UpNextStrip: View {
    /// As wide as the words ask for, and never so wide that the next box is out of sight.
    @ScaledMetric(relativeTo: .body) private var width: CGFloat = 270
    let entries: [UpNextEntry]
    let file: (Item) -> Void
    @Environment(AppModel.self) private var app
    @Environment(\.opensBeside) private var opensBeside

    /// The one that is read beside the list, which a row says by being chosen.
    private var open: String? { opensBeside.flatMap { app.standing.shown(on: $0.tab) } }

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 12) {
                ForEach(entries, id: \.rank) { entry in
                    PlaceLink(place: .item(entry.item.id)) { card(entry) }
                        .buttonStyle(.plain)
                        .hoverEffect(.lift)
                        .contentShape(.contextMenuPreview, .rect(cornerRadius: 26))
                        .modifier(ItemMenu(item: entry.item, reason: entry.reason, file: file))
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .scrollTargetLayout()
        }
        .contentMargins(.horizontal, Theme.margin, for: .scrollContent)
        .scrollTargetBehavior(.viewAligned)
        .scrollIndicators(.hidden)
    }

    private func card(_ entry: UpNextEntry) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(entry.item.name).font(.rowTitle).foregroundStyle(Ink.ink).lines(3)
            Text(heard(entry.reason)).font(.meta).foregroundStyle(Ink.inkMuted).lines(3)
            Spacer(minLength: 0)
        }
        .multilineTextAlignment(.leading)
        .boxed()
        .frame(width: min(width, 330))
        .overlay {
            if entry.item.id == open {
                RoundedRectangle(cornerRadius: 26).strokeBorder(Ink.action, lineWidth: 2)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(entry.item.id == open ? .isSelected : [])
    }
}
