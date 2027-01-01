import SwiftUI

/// Search over items, highlights, notes and the pages of the Encyclopedia.
struct SearchScreen: View {
    @Environment(AppModel.self) private var app
    @State private var words = Self.first
    @State private var results: [SearchResult]?
    @State private var failure: Failure?
    @State private var attempt = 0
    /// The API could not be reached, and these were found on the phone.
    @State private var isLocal = false
    @State private var recent: [String] = []
    /// The items of what was found that the phone held then: one it holds no more was deleted since.
    @State private var held: Set<String> = []
    /// The item whose Collections are chosen.
    @State private var filed: Item?

    var body: some View {
        @Bindable var standing = app.standing
        NavigationStack(path: $standing[.search]) {
            let found = shown
            List {
                if asked.isEmpty, !recent.isEmpty { earlier }
                if isLocal, !found.isEmpty {
                    Text(Self.local)
                        .font(.meta)
                        .foregroundStyle(Ink.inkMuted)
                        .paperRow()
                        .listRowSeparator(.hidden)
                }
                ForEach(found, id: \.self) { result in
                    if let place = result.place {
                        let item = result.kind == .item ? app.library.kept.item(result.id) : nil
                        NavigationLink(value: place) { row(result, item) }
                            .paperRow()
                            .topLine(result != found.first)
                            .endLine(result != found.last)
                            .modifier(FoundMenu(item: item) { filed = $0 })
                    }
                }
            }
            .listStyle(.plain)
            .onPaper()
            .scrollDismissesKeyboard(.immediately)
            .overlay { state(isEmpty: found.isEmpty) }
            .navigationTitle("Search")
            .toolbarTitleDisplayMode(.inlineLarge)
            .libraryPlaces()
            .searchable(text: $words, prompt: "Items, highlights, notes and pages")
            .onSubmit(of: .search) { remember() }
        }
        .sheet(item: $filed) { CollectionsSheet(item: $0.id, library: app.library) }
        .onAppear { recent = app.library.kept.searches }
        // Another place of the app sent the member here with something to look for.
        .onChange(of: Doorbell.shared.words, initial: true) { _, asked in
            guard let asked else { return }
            Doorbell.shared.words = nil
            words = asked
        }
        // A search that led somewhere is one to come back to.
        .onChange(of: app.standing[.search].count) { before, now in if before == 0, now > 0 { remember() } }
        .task(id: "\(attempt) \(words)") { await search() }
        // What is found on the phone follows what the phone holds: its first reading may still run.
        .onChange(of: app.changes) {
            guard let results else { return }
            if isLocal { take(app.library.kept.search(words)) } else { hold(results) }
        }
    }

    private var asked: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var shown: [SearchResult] {
        (results ?? []).filter { result in
            guard let item = result.itemId, held.contains(item) else { return true }
            return app.library.kept.item(item) != nil
        }
    }

    private func take(_ found: [SearchResult]) {
        held = []
        hold(found)
        results = found
    }

    /// Also what the phone came to hold after it was found.
    private func hold(_ found: [SearchResult]) {
        held.formUnion(found.compactMap(\.itemId).filter { app.library.kept.item($0) != nil })
    }

    private func remember() {
        app.library.remember(search: asked)
        recent = app.library.kept.searches
    }

    private func forget(_ search: String?) {
        app.library.kept.forget(search: search)
        withAnimation { recent = app.library.kept.searches }
    }

    /// What was looked for before, on this phone (decision 1135).
    @ViewBuilder private var earlier: some View {
        HStack(alignment: .firstTextBaseline) {
            Text("Recent searches").font(.heading).foregroundStyle(Ink.ink)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            Button("Clear") { forget(nil) }.buttonStyle(QuietButton())
                .accessibilityLabel("Clear recent searches")
        }
        .paperRow()
        .listRowSeparator(.hidden)
        ForEach(recent, id: \.self) { search in
            Button {
                words = search
            } label: {
                Label {
                    Text(search).foregroundStyle(Ink.ink)
                } icon: {
                    Image(systemName: "clock.arrow.circlepath").foregroundStyle(Ink.inkMuted)
                }
            }
            .paperRow()
            .topLine(search != recent.first)
            .endLine(search != recent.last)
            .swipeActions {
                Button("Remove", systemImage: "trash", role: .destructive) { forget(search) }
            }
        }
    }

    private static let local =
        "Without a connection, only titles, highlights and notes on this iPhone are searched."

    @ViewBuilder private func state(isEmpty: Bool) -> some View {
        if let failure {
            FailureView(failure: failure) { attempt += 1 }
        } else if results != nil, isEmpty {
            if isLocal {
                NothingHere(title: "Nothing found", symbol: "magnifyingglass", words: Self.local)
            } else {
                ContentUnavailableView.search(text: words)
            }
        } else if results == nil, !asked.isEmpty {
            ProgressView("Searching…")
        } else if asked.isEmpty, recent.isEmpty {
            NothingHere(
                title: "Search your library", symbol: "magnifyingglass",
                words: "Items, your highlights and notes, and the pages of the Encyclopedia.")
        }
    }

    private func row(_ result: SearchResult, _ item: Item?) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            // An item says what it is and where it is from, as in every list.
            Text(item.map { $0.meta(showsShelf: $0.shelf != .reading) } ?? kind(result))
                .font(.meta).foregroundStyle(Ink.inkMuted)
            if let title = result.title {
                Text(title).font(.rowTitle).foregroundStyle(Ink.ink).lines(2)
            }
            // Found on the phone, an item has no words beside that line.
            if !(isLocal && item != nil), !result.snippet.isEmpty {
                Text(marked(result.snippet, asked))
                    .font(.label).foregroundStyle(Ink.inkReading).lines(4)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func kind(_ result: SearchResult) -> String {
        switch result.kind {
        case .highlight: "Highlight"
        case .note: "Your note"
        case .page: result.pageKind.map(kindWords) ?? "Page"
        default: "Item"
        }
    }

    private func search() async {
        let asked = self.asked
        guard !asked.isEmpty else {
            results = nil
            failure = nil
            return
        }
        // The member is still typing: one question for a word, not one for each letter.
        guard (try? await Task.sleep(for: .milliseconds(350))) != nil else { return }
        do {
            let found = try await app.api.search(asked).results.filter { $0.place != nil }
            guard !Task.isCancelled else { return }
            take(found)
            isLocal = false
            failure = nil
        } catch let error as Failure where error.isOffline {
            guard !Task.isCancelled else { return }
            take(app.library.kept.search(asked))
            isLocal = true
            failure = nil
        } catch let error as Failure {
            results = nil
            failure = error
        } catch {}
    }

    private static var first: String {
        #if DEBUG
            UserDefaults.standard.string(forKey: "search") ?? ""
        #else
            ""
        #endif
    }
}

/// The menu an item has in every list, for a result that is one.
private struct FoundMenu: ViewModifier {
    let item: Item?
    let file: (Item) -> Void

    func body(content: Content) -> some View {
        if let item {
            content.modifier(ItemMenu(item: item, file: file))
        } else {
            content
        }
    }
}

/// The words that were looked for stand out where they were found.
func marked(_ text: String, _ asked: String) -> AttributedString {
    var shown = AttributedString(text)
    for word in asked.split(whereSeparator: \.isWhitespace) where word.count > 1 {
        var from = text.startIndex
        while let found = text.range(
            of: word, options: [.caseInsensitive, .diacriticInsensitive],
            range: from..<text.endIndex), !found.isEmpty
        {
            if let range = Range(found, in: shown) {
                shown[range].font = Font.label.weight(.semibold)
            }
            from = found.upperBound
        }
    }
    return shown
}

extension SearchResult {
    /// What it opens: a page, or the item it is of, at the highlight.
    var place: LibraryPlace? {
        if kind == .page { return .page(id) }
        return itemId.map { .item($0, at: kind == .highlight ? id : nil) }
    }
}
