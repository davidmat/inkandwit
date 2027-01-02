import SwiftUI

/// What a list of entries holds, as in the web app.
enum EntryView: String, CaseIterable, Identifiable {
    case unread, all, saved
    var id: Self { self }
    var words: String {
        switch self {
        case .unread: String(localized: "Unread")
        case .all: String(localized: "All")
        case .saved: String(localized: "Saved")
        }
    }
}

/// The entries of Feeds as a list shows them: of all sources, of a folder or of one source.
@Observable
final class PeriodicalsModel {
    static let page = 50

    private(set) var scope = Kept.Scope.all
    private(set) var view = EntryView.unread
    /// What is looked for in this list: in the titles, and in the names of the sources.
    private(set) var words = ""
    private(set) var entries: [Entry] = []
    private(set) var sources: [SyncSource] = []
    private(set) var unread: [String: Int] = [:]
    private(set) var hasMore = false

    func show(_ scope: Kept.Scope, _ view: EntryView, _ kept: Kept) {
        self.scope = scope
        self.view = view
        begin(kept)
    }

    func look(for words: String, _ kept: Kept) {
        let asked = words.trimmed
        guard asked != self.words else { return }
        self.words = asked
        begin(kept)
    }

    /// The unread entries on one side of another in the list as it is shown, with what it is narrowed
    /// to, and also those that were not scrolled to.
    func unread(_ side: Kept.Side, _ entry: Entry, _ kept: Kept) -> [String] {
        kept.unread(side, entry.id, in: scope, saved: view == .saved, words: words)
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

    /// Whether what follows this entry is to be read already, so that nobody scrolls into the end.
    func isNearEnd(_ id: String) -> Bool {
        hasMore && entries.suffix(15).contains { $0.id == id }
    }

    private func read(_ kept: Kept, _ length: Int) {
        sources = kept.sources
        unread = kept.unread()
        // What it was about is gone: unsubscribed from, or renamed elsewhere.
        if !isThere(scope) {
            scope = .all
            entries = []
        }
        let found = kept.entries(
            scope, unread: view == .unread, saved: view == .saved, words: words,
            beside: entries.map(\.id), limit: length + 1)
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
        case .all: String(localized: "All sources")
        case .source(let id): sources.first { $0.id == id }?.name ?? String(localized: "All sources")
        case .folder(let folder): folder
        }
    }

    /// The one source the list is of, when it is of one.
    var only: SyncSource? {
        guard case .source(let id) = scope else { return nil }
        return sources.first { $0.id == id }
    }

    private func isInside(_ source: SyncSource) -> Bool {
        switch scope {
        case .all: true
        case .source(let id): source.id == id
        case .folder(let folder): source.folder == folder
        }
    }

    /// A source that was just subscribed to is read by the API in a moment.
    var isChecking: Bool { sources.contains { $0.status == .pending } }
    /// One of those the list is of.
    var isCheckingHere: Bool { sources.contains { $0.status == .pending && isInside($0) } }
}

struct PeriodicalsScreen: View {
    @Environment(AppModel.self) private var app
    @State private var model = PeriodicalsModel()
    @State private var sheet = PeriodicalsScreen.first
    @State private var asksAll = false
    @State private var words = ""
    @Environment(\.hasRoom) private var hasRoom

    var body: some View {
        @Bindable var standing = app.standing
        Group {
            if ThisDevice.isPad {
                Columns(
                    tab: .periodicals, nothing: (String(localized: "Choose an entry to read"), "newspaper")
                ) {
                    feed
                } place: {
                    opened($0)
                }
            } else {
                NavigationStack(path: $standing[.periodicals]) {
                    feed.navigationDestination(for: LibraryPlace.self) { opened($0) }
                }
            }
        }
        .onChange(of: words) { model.look(for: words, app.library.kept) }
        .onChange(of: app.changes, initial: true) { model.read(app.library.kept) }
        .sheet(item: $sheet) { SourcesSheet(model: model, path: $0.path) }
        .task(id: model.isChecking) {
            // Most are read in seconds; one that takes long is asked about less and less often.
            var pause = Duration.seconds(3)
            while model.isChecking, (try? await Task.sleep(for: pause)) != nil {
                await app.library.sync()
                pause = min(pause * 1.5, .seconds(60))
            }
        }
    }

    private var feed: some View {
        list
            .reportsBars()
            .switchBar { if !model.sources.isEmpty { views } }
            .navigationTitle("Feeds")
            .tabTitle(hasSwitch: true)
            .searchable(text: $words, prompt: "Titles and sources")
            .toolbar {
                if !model.sources.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) { readAll }
                    ToolbarSpacer(.fixed, placement: .topBarTrailing)
                }
                LibraryToolbar()
            }
            .keys(keys, follows: [app.standing.shown(on: .periodicals) ?? "", model.name])
    }

    @ViewBuilder private func opened(_ place: LibraryPlace) -> some View {
        if case .entry(let id) = place {
            EntryScreen(id: id, order: model)
        } else {
            place.screen
        }
    }

    private var keys: [Key: Keys.Act] {
        var keys: [Key: Keys.Act] = [
            .refresh: .init { Task { await refresh() } },
            .sources: .init { sheet = .sources },
        ]
        guard !model.sources.isEmpty else { return keys }
        keys[.readAll] = .init(isOn: model.unread(in: model.scope) > 0) { asksAll = true }
        for (key, view) in zip(Key.views, EntryView.allCases) {
            keys[key] = .init(words: view.words, isOn: view != model.view) {
                model.show(model.scope, view, app.library.kept)
            }
        }
        // From the entry that is open beside the list.
        if let id = app.standing.shown(on: .periodicals),
            let entry = model.entries.first(where: { $0.id == id })
        {
            keys[.older] = .init(isOn: id != model.entries.last?.id) {
                app.markRead(model.unread(.older, entry, app.library.kept))
            }
            keys[.newer] = .init(isOn: id != model.entries.first?.id) {
                app.markRead(model.unread(.newer, entry, app.library.kept))
            }
        }
        return keys
    }

    /// Beside a text, what is chosen is the entry that is open.
    private var selection: Binding<Set<String>>? {
        ThisDevice.isPad ? app.beside(.periodicals, hasRoom: hasRoom) { .entry($0) } : nil
    }

    private var list: some View {
        List(selection: selection) {
            if !model.sources.isEmpty {
                which
                    .paperRow()
                    .selectionDisabled()
                    .listRowSeparator(.hidden)
            }
            ForEach(model.entries) { entry in
                row(entry)
                    .topLine(entry.id != model.entries.first?.id)
                    .onAppear {
                        if model.isNearEnd(entry.id) { model.more(app.library.kept) }
                    }
            }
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
        .refreshable { await refresh() }
        .overlay { state }
    }

    /// Reads what is new. The list of one source asks the source itself, which is otherwise read once
    /// an hour. That there is no connection is said, since the list itself looks the same.
    private func refresh() async {
        var unchecked: Error?
        if let source = model.only {
            do { try await app.library.check(source) } catch { unchecked = error }
        }
        await app.library.refresh()
        model.begin(app.library.kept)
        // A page that was never read says why itself.
        guard app.library.isWhole || !model.entries.isEmpty else { return }
        if let failure: Error = app.library.failure ?? unchecked { app.say(failure) }
    }

    /// Which sources the list is of.
    private var which: some View {
        Button {
            sheet = .sources
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(model.name).font(.heading).foregroundStyle(Ink.ink).lines(1)
                    Image(systemName: "chevron.down")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Ink.inkMuted)
                }
                if let trouble = model.only?.trouble, !model.entries.isEmpty {
                    Text(trouble).font(.meta).foregroundStyle(Ink.danger)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityLabel("Sources: \(model.name)")
        .accessibilityValue(model.only?.trouble ?? "")
    }

    private var views: some View {
        Picker(
            "Entries",
            selection: Binding(
                get: { model.view },
                set: { model.show(model.scope, $0, app.library.kept) })
        ) {
            Text(unreadWords).tag(EntryView.unread)
            Text(EntryView.all.words).tag(EntryView.all)
            Text(EntryView.saved.words).tag(EntryView.saved)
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
        return count == 0 ? String(localized: "Unread") : String(localized: "Unread \(count)")
    }

    private var question: String {
        let count = model.unread(in: model.scope)
        let name = model.name
        return switch (model.scope == .all, count == 1) {
        case (true, true): String(localized: "Mark 1 entry in all sources as read?")
        case (true, false): String(localized: "Mark \(count) entries in all sources as read?")
        case (false, true): String(localized: "Mark 1 entry in \(name) as read?")
        case (false, false): String(localized: "Mark \(count) entries in \(name) as read?")
        }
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
            if app.library.isWhole, !model.words.isEmpty {
                ContentUnavailableView.search(text: model.words)
            } else if app.library.isWhole {
                let empty = nothing
                ContentUnavailableView {
                    Label(empty.title, systemImage: empty.symbol)
                } description: {
                    Text(empty.words).foregroundStyle(Ink.inkMuted)
                } actions: {
                    way
                }
            } else if let failure = app.library.failure {
                FailureView(failure: failure) { await app.library.refresh() }
            } else {
                ProgressView("Loading…")
            }
        }
    }

    /// What can be done about an empty list.
    @ViewBuilder private var way: some View {
        if model.sources.isEmpty {
            Button("Subscribe") { sheet = .subscribe }.buttonStyle(FilledButton())
        } else if model.view == .saved || model.isCheckingHere {
            EmptyView()
        } else if let source = model.only, source.trouble != nil {
            Button("Its settings") { sheet = .settings(source.id) }.buttonStyle(PaleButton())
        } else if model.view == .unread {
            Button("Show all entries") { model.show(model.scope, .all, app.library.kept) }
                .buttonStyle(PaleButton())
        }
    }

    private var nothing: (title: String, symbol: String, words: String) {
        if model.sources.isEmpty {
            return (
                String(localized: "No subscriptions yet"), "newspaper",
                String(
                    localized:
                        "Subscribe to feeds and sites, and read what they publish here. Entries leave after 30 days unless you save them."
                )
            )
        }
        if model.view == .saved {
            return (
                String(localized: "Nothing saved yet"), "tray.and.arrow.down",
                String(
                    localized: "Swipe an entry to the left to save it. It becomes an item in your library.")
            )
        }
        if model.isCheckingHere {
            return (
                String(localized: "No entries yet"), "newspaper",
                String(localized: "A new subscription is being read. Its entries appear here in a moment.")
            )
        }
        if let trouble = model.only?.trouble {
            return (String(localized: "This source could not be read"), "exclamationmark.triangle", trouble)
        }
        if model.view == .all {
            return (
                String(localized: "No entries yet"), "newspaper",
                String(localized: "New ones appear here after the next check.")
            )
        }
        return (
            String(localized: "You have read everything"), "checkmark.circle",
            String(localized: "Entries leave 30 days after they arrive unless you save them.")
        )
    }

    private func row(_ entry: Entry) -> some View {
        PlaceRow(place: .entry(entry.id)) {
            EntryRow(
                entry: entry, source: model.source(of: entry), isInSource: model.only != nil)
        }
        .openRow(entry.id)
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
            if entry.id != model.entries.last?.id {
                sideButton(String(localized: "Mark older as read"), "arrow.down.to.line", .older, entry)
            }
            if entry.id != model.entries.first?.id {
                sideButton(String(localized: "Mark newer as read"), "arrow.up.to.line", .newer, entry)
            }
            if model.only == nil, let source = model.source(of: entry) {
                Button("Only \(source.name)", systemImage: "line.3.horizontal.decrease") {
                    model.show(.source(source.id), model.view, app.library.kept)
                }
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

    private func sideButton(
        _ words: String, _ symbol: String, _ side: Kept.Side, _ entry: Entry
    ) -> some View {
        Button(words, systemImage: symbol) {
            app.markRead(model.unread(side, entry, app.library.kept))
        }
    }

    private func saveButton(_ entry: Entry) -> some View {
        Button("Save", systemImage: "tray.and.arrow.down") { app.save(entry) }
    }

    /// What the sheet opens at.
    private enum Sheet: Hashable, Identifiable {
        case sources, subscribe
        case settings(String)
        var id: Self { self }

        var path: [SourcePlace] {
            switch self {
            case .sources: []
            case .subscribe: [.subscribe]
            case .settings(let source): [.settings(source)]
            }
        }
    }

    /// The pictures open the sources at once: `-sources YES`, and `-source src1` the settings of one.
    private static var first: Sheet? {
        #if DEBUG
            if let source = UserDefaults.standard.string(forKey: "source") { return .settings(source) }
            return UserDefaults.standard.bool(forKey: "sources") ? .sources : nil
        #else
            nil
        #endif
    }
}

extension AppModel {
    func mark(_ entry: Entry, read: Bool) {
        do { try library.make(.readEntry(id: entry.id, read: read)) } catch { say(error) }
    }

    /// Marks several as read, with one Undo for exactly these.
    func markRead(_ entries: [String]) {
        guard !entries.isEmpty else {
            notice = Notice(words: String(localized: "Those are read already."))
            return
        }
        do {
            try library.make(.readThese(entries: entries, read: true))
            notice = Notice(
                words: entries.count == 1
                    ? String(localized: "Marked an entry as read.")
                    : String(localized: "Marked \(entries.count) entries as read.")
            ) { [library] in
                try library.make(.readThese(entries: entries, read: false))
            }
        } catch {
            say(error)
        }
    }

    func save(_ entry: Entry) {
        do {
            try library.make(.saveEntry(id: entry.id, title: entry.name))
            notice = Notice(words: String(localized: "Saved “\(entry.name)” to your library."))
        } catch {
            say(error)
        }
    }
}

struct EntryRow: View {
    let entry: Entry
    let source: SyncSource?
    /// In the list of one source, whose name no row repeats.
    var isInSource = false

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .center, spacing: 6) {
                if isInSource {
                    Text(entry.metaInSource(source?.name)).lines(1)
                } else {
                    SourceIcon(source?.name ?? entry.sourceTitle ?? "", source?.iconUrl)
                    Text(entry.meta(source: source?.name)).lines(1)
                }
                if entry.isSaved { Text("Saved").foregroundStyle(Ink.success) }
            }
            .font(.meta)
            .foregroundStyle(Ink.inkMuted)
            title
                .foregroundStyle(entry.isRead ? Ink.inkMuted : Ink.ink)
                // As in a list of mail the dot stands in the margin, so every line begins at the
                // same place. Pink says there is something new, and what was read steps back.
                .overlay(alignment: .leadingFirstTextBaseline) {
                    if !entry.isRead {
                        Circle().fill(Ink.pink).frame(width: 8, height: 8)
                            .offset(x: -12, y: -2)
                            .accessibilityElement().accessibilityLabel("Unread")
                    }
                }
            if entry.title != nil, let summary = entry.summary {
                Text(summary).font(.meta).foregroundStyle(Ink.inkMuted).lines(2)
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// A post without a title is its own words.
    @ViewBuilder private var title: some View {
        if entry.title == nil, let summary = entry.summary {
            Text(summary).font(.body).lines(4)
        } else {
            Text(entry.name).font(.rowTitle).lines(3)
        }
    }
}
