import SwiftUI

/// The entries of Feeds as a list shows them: of all sources, of a folder or of one source.
@Observable
final class PeriodicalsModel {
    static let page = 50

    private(set) var scope = Kept.Scope.all
    private(set) var showsAll = false
    private(set) var entries: [Entry] = []
    private(set) var sources: [SyncSource] = []
    private(set) var unread: [String: Int] = [:]
    private(set) var hasMore = false

    func show(_ scope: Kept.Scope, all: Bool, _ kept: Kept) {
        self.scope = scope
        showsAll = all
        begin(kept)
    }

    /// Reads the list from its start: of Unread, only what is unread now.
    func begin(_ kept: Kept) {
        entries = []
        read(kept)
    }

    /// Reads the list again from the phone, as long as it was. An entry that was read meanwhile
    /// keeps its place among the unread ones, so nothing moves under a finger.
    func read(_ kept: Kept) { read(kept, max(entries.count, Self.page)) }

    func more(_ kept: Kept) { read(kept, entries.count + Self.page) }

    private func read(_ kept: Kept, _ length: Int) {
        sources = kept.sources
        unread = kept.unread()
        // What it was about is gone: unsubscribed from, or renamed elsewhere.
        if !isThere(scope) {
            scope = .all
            entries = []
        }
        let found = kept.entries(
            scope, unread: !showsAll, beside: entries.map(\.id), limit: length + 1)
        entries = Array(found.prefix(length))
        hasMore = found.count > length
    }

    private func isThere(_ scope: Kept.Scope) -> Bool {
        switch scope {
        case .all: true
        case .source(let id): sources.contains { $0.id == id }
        case .folder(let folder): sources.contains { $0.folder == folder }
        }
    }

    var folders: [String] {
        Set(sources.compactMap(\.folder)).sorted {
            $0.localizedStandardCompare($1) == .orderedAscending
        }
    }

    func sources(in folder: String?) -> [SyncSource] { sources.filter { $0.folder == folder } }

    func source(of entry: Entry) -> SyncSource? { sources.first { $0.id == entry.sourceId } }

    func unread(in scope: Kept.Scope) -> Int {
        switch scope {
        case .all: unread.values.reduce(0, +)
        case .source(let id): unread[id] ?? 0
        case .folder(let folder): sources(in: folder).reduce(0) { $0 + (unread[$1.id] ?? 0) }
        }
    }

    var name: String {
        switch scope {
        case .all: "All sources"
        case .source(let id): sources.first { $0.id == id }?.name ?? "All sources"
        case .folder(let folder): folder
        }
    }

    /// A source that was just subscribed to is read by the API in a moment.
    var isChecking: Bool { sources.contains { $0.status == .pending } }
}

/// Where the reader of an entry is in the way back.
struct EntryPlace: Hashable {
    var id: String
}

struct PeriodicalsScreen: View {
    @Environment(AppModel.self) private var app
    @State private var model = PeriodicalsModel()
    @State private var showsSources = PeriodicalsScreen.opensSources
    @State private var asksAll = false

    var body: some View {
        NavigationStack {
            list
                .switchBar { if !model.sources.isEmpty { unreadOrAll } }
                .navigationTitle("Feeds")
                .toolbarTitleDisplayMode(.inlineLarge)
                .toolbar {
                    if !model.sources.isEmpty {
                        ToolbarItem(placement: .topBarTrailing) { readAll }
                        ToolbarSpacer(.fixed, placement: .topBarTrailing)
                    }
                    LibraryToolbar()
                }
                .navigationDestination(for: EntryPlace.self) { place in
                    EntryScreen(id: place.id, order: model)
                }
                .navigationDestination(for: String.self) { ItemScreen(id: $0) }
        }
        .onChange(of: app.changes, initial: true) { model.read(app.library.kept) }
        .sheet(isPresented: $showsSources) { SourcesSheet(model: model) }
        .task(id: model.isChecking) {
            while model.isChecking, (try? await Task.sleep(for: .seconds(5))) != nil {
                await app.library.sync()
            }
        }
    }

    private var list: some View {
        List {
            if !model.sources.isEmpty {
                which
                    .paperRow()
                    .listRowSeparator(.hidden)
            }
            ForEach(model.entries) { entry in row(entry) }
            if model.hasMore {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .paperRow()
                    .listRowSeparator(.hidden)
                    .id(model.entries.count)
                    .onAppear { model.more(app.library.kept) }
            }
        }
        .listStyle(.plain)
        .onPaper()
        .refreshable {
            await app.library.refresh()
            model.begin(app.library.kept)
        }
        .overlay { state }
    }

    /// Which sources the list is of.
    private var which: some View {
        Button {
            showsSources = true
        } label: {
            LabeledContent("Sources") {
                HStack(spacing: 6) {
                    Text(model.name).lines(1)
                    Image(systemName: "chevron.up.chevron.down").imageScale(.small)
                }
                .foregroundStyle(Ink.link)
            }
        }
        .accessibilityLabel("Sources: \(model.name)")
    }

    private var unreadOrAll: some View {
        Picker(
            "Entries",
            selection: Binding(
                get: { model.showsAll },
                set: { model.show(model.scope, all: $0, app.library.kept) })
        ) {
            Text(unreadWords).tag(false)
            Text("All").tag(true)
        }
    }

    private var readAll: some View {
        Button("Mark all as read", systemImage: "checkmark.circle") { asksAll = true }
            .barSign()
            .disabled(model.unread(in: model.scope) == 0)
            .confirmationDialog(question, isPresented: $asksAll, titleVisibility: .visible) {
                Button("Mark as read") { markAll() }
            } message: {
                Text("Entries that arrive from now on stay unread.")
            }
    }

    private var unreadWords: String {
        let count = model.unread(in: model.scope)
        return count == 0 ? "Unread" : "Unread \(count)"
    }

    private var question: String {
        let count = model.unread(in: model.scope)
        let place = model.scope == .all ? "all sources" : model.name
        return "Mark \(count) \(count == 1 ? "entry" : "entries") in \(place) as read?"
    }

    private func markAll() {
        let kept = app.library.kept
        guard let before = kept.newestUnread(model.scope) else { return }
        var source: String?
        var folder: String?
        switch model.scope {
        case .all: break
        case .source(let id): source = id
        case .folder(let name): folder = name
        }
        do {
            try app.library.make(.readEntries(source: source, folder: folder, before: before))
            model.begin(kept)
        } catch {
            app.say(error)
        }
    }

    /// The one state a list shows while it has no rows.
    @ViewBuilder private var state: some View {
        if model.entries.isEmpty {
            if app.library.isWhole {
                ContentUnavailableView {
                    Label(emptyTitle, systemImage: "newspaper")
                } description: {
                    Text(emptyWords).foregroundStyle(Ink.inkMuted)
                } actions: {
                    if model.sources.isEmpty {
                        Button("Subscribe") { showsSources = true }.buttonStyle(FilledButton())
                    }
                }
            } else if let failure = app.library.failure {
                FailureView(failure: failure) { await app.library.refresh() }
            } else {
                ProgressView("Loading…")
            }
        }
    }

    private var emptyTitle: String {
        if model.sources.isEmpty { return "No subscriptions yet" }
        return model.showsAll || model.isChecking ? "No entries yet" : "You have read everything"
    }

    private var emptyWords: String {
        if model.sources.isEmpty {
            return
                "Subscribe to feeds and sites, and read what they publish here. Entries leave after 30 days unless you save them."
        }
        if model.isChecking {
            return "A new subscription is being read. Its entries appear here in a moment."
        }
        return model.showsAll
            ? "New ones appear here after the next check."
            : "Entries leave 30 days after they arrive unless you save them."
    }

    private func row(_ entry: Entry) -> some View {
        NavigationLink(value: EntryPlace(id: entry.id)) {
            EntryRow(entry: entry, source: model.source(of: entry)?.name)
        }
        .paperRow()
        .swipeActions(edge: .leading) { readButton(entry).tint(Ink.action.color) }
        .swipeActions(edge: .trailing) {
            if !entry.isSaved { saveButton(entry).tint(Ink.inkMuted.color) }
        }
        .contextMenu {
            readButton(entry)
            if !entry.isSaved { saveButton(entry) }
            if let url = URL(string: entry.url) {
                ShareLink(item: url)
                Link(destination: url) { Label("Open the original", systemImage: "safari") }
            }
        } preview: {
            Peek(
                name: entry.name, line: entry.meta(source: model.source(of: entry)?.name),
                words: entry.summary)
        }
    }

    private func readButton(_ entry: Entry) -> some View {
        Button(
            entry.isRead ? "Mark as unread" : "Mark as read",
            systemImage: entry.isRead ? "circle" : "checkmark"
        ) { app.mark(entry, read: !entry.isRead) }
    }

    private func saveButton(_ entry: Entry) -> some View {
        Button("Save", systemImage: "tray.and.arrow.down") { app.save(entry) }
    }

    /// The pictures open the sources at once.
    private static var opensSources: Bool {
        #if DEBUG
            UserDefaults.standard.bool(forKey: "sources")
        #else
            false
        #endif
    }
}

extension AppModel {
    func mark(_ entry: Entry, read: Bool) {
        do { try library.make(.readEntry(id: entry.id, read: read)) } catch { say(error) }
    }

    func save(_ entry: Entry) {
        do {
            try library.make(.saveEntry(id: entry.id, title: entry.name))
            notice = Notice(words: "Saved “\(entry.name)” to your library.")
        } catch {
            say(error)
        }
    }
}

struct EntryRow: View {
    let entry: Entry
    let source: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                // As on the web: pink says there is something new, and what was read steps back.
                if !entry.isRead {
                    Circle().fill(Ink.pink).frame(width: 9, height: 9)
                        .accessibilityElement().accessibilityLabel("Unread")
                }
                Text(entry.meta(source: source)).lines(1)
                if entry.isSaved { Text("Saved").foregroundStyle(Ink.success) }
            }
            .font(.meta)
            .foregroundStyle(Ink.inkMuted)
            Text(entry.name)
                .font(.rowTitle)
                .foregroundStyle(entry.isRead ? Ink.inkMuted : Ink.ink)
                .lines(3)
            if let summary = entry.summary {
                Text(summary).font(.meta).foregroundStyle(Ink.inkMuted).lines(2)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
