import SwiftUI

/// Search over items, highlights, notes and the pages of the Encyclopedia.
struct SearchScreen: View {
    @Environment(AppModel.self) private var app
    @State private var model = SearchScreen.first
    @State private var attempt = 0
    @State private var wasAsked = false
    @FocusState private var isTyping: Bool
    @Environment(\.hasRoom) private var hasRoom
    /// The item whose Collections are chosen.
    @State private var filed: Item?

    var body: some View {
        @Bindable var app = app
        @Bindable var standing = app.standing
        NavigationStack(path: $standing[.search]) {
            let found = model.shown(app.library)
            List {
                if model.ask.isNarrowed {
                    NarrowedRow(
                        words: String(
                            localized: "Filtered by: \(model.ask.narrowedTo.joined(separator: ", "))")
                    ) {
                        model.ask = model.ask.wide
                    }
                }
                ForEach(model.offers) { offer($0).topLine($0 != model.offers.first) }
                if !model.ask.isAsked, !model.ask.isNarrowed, !model.recent.isEmpty { earlier }
                if model.reach == .phone, !found.isEmpty {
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
            .tabTitle()
            // In a narrow window of an iPad the bar leaves the title out.
            .heading(String(localized: "Search"), isShown: !hasRoom)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { narrow } }
            .libraryPlaces()
            .searchable(
                text: $model.ask.words, tokens: $model.ask.tokens, isPresented: $app.isSearching,
                // In the bar of an iPad it is a sign alone once there are words in it.
                placement: hasRoom ? .navigationBarDrawer(displayMode: .always) : .automatic,
                prompt: "Items, highlights, notes and pages"
            ) { Label($0.words, systemImage: $0.symbol) }
            .searchScopes($model.ask.scope) {
                Text("All").tag(SearchKind?.none)
                ForEach(SearchKind.scopes, id: \.self) { Text($0.plural).tag(Optional($0)) }
            }
            .searchFocused($isTyping)
            .onChange(of: app.searches, initial: true) { before, now in
                // Also when it is this key that brought the tab up for the first time.
                if now > 0, before != now || !wasAsked { isTyping = true }
                wasAsked = true
            }
            // A search that is left while its field is typed in would keep the tabs away from the others.
            .onChange(of: app.standing.tab) { _, tab in if tab != .search { isTyping = false } }
            .onChange(of: app.leavesSearchFor) { _, tab in if let tab { leave(for: tab) } }
            .onSubmit(of: .search) { model.remember(app.library) }
        }
        .sheet(item: $filed) { CollectionsSheet(item: $0.id, library: app.library) }
        .onAppear { model.readRecent(app.library) }
        // A search that led somewhere is one to come back to.
        .onChange(of: app.standing[.search].count) { before, now in
            if before == 0, now > 0 { model.remember(app.library) }
        }
        .task { await model.readPlaces(app.library) }
        .task(id: Asked(ask: model.ask, attempt: attempt)) { await model.search(app.library) }
        .onChange(of: app.changes) { Task { await model.follow(app.library) } }
        .onChange(of: Doorbell.shared.search, initial: true) { _, ask in
            guard let ask else { return }
            Doorbell.shared.search = nil
            app.standing[.search] = []
            model.ask = ask
        }
    }

    /// Ends the search before its tab is left, and keeps what was asked, which the system clears.
    private func leave(for tab: Standing.Tab) {
        let ask = model.ask
        app.isSearching = false
        Task {
            // As long as the system takes to bring the tabs back.
            try? await Task.sleep(for: .milliseconds(400))
            model.ask = ask
            app.leavesSearchFor = nil
            app.standing.tab = tab
        }
    }

    private struct Asked: Hashable {
        var ask: SearchAsk
        var attempt: Int
    }

    // MARK: What it is narrowed to

    /// Every kind, Topic and Collection, for who does not know a name to type.
    private var narrow: some View {
        Menu {
            Picker("Kind", selection: $model.ask.type) {
                Text("Any kind").tag(ItemType?.none)
                ForEach(ItemType.kinds, id: \.self) { Text($0.plural).tag(Optional($0)) }
            }
            .pickerStyle(.menu)
            Toggle("Only notes", systemImage: "note.text", isOn: $model.ask.isOfNotes)
            places(String(localized: "Topic"), String(localized: "Any Topic"), model.topics, $model.ask.topic)
            places(
                String(localized: "Collection"), String(localized: "Any Collection"), model.collections,
                $model.ask.collection)
        } label: {
            Label("Filter", systemImage: "line.3.horizontal.decrease")
        }
        .barSign()
    }

    @ViewBuilder private func places(
        _ name: String, _ any: String, _ places: [SearchPlace], _ chosen: Binding<SearchPlace?>
    ) -> some View {
        if !places.isEmpty {
            Picker(name, selection: chosen) {
                Text(any).tag(SearchPlace?.none)
                ForEach(places, id: \.self) { Text($0.name).tag(Optional($0)) }
            }
            .pickerStyle(.menu)
        }
    }

    /// What was typed is the name of something the search can be held to.
    private func offer(_ token: SearchToken) -> some View {
        Button {
            model.take(token)
        } label: {
            Label {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(token.words).foregroundStyle(Ink.ink)
                    if let sort = token.sort { Text(sort).font(.meta).foregroundStyle(Ink.inkMuted) }
                }
            } icon: {
                Image(systemName: token.symbol).foregroundStyle(Ink.action)
            }
        }
        .paperRow()
        .accessibilityLabel("Only \(token.words)")
    }

    // MARK: The last searches

    /// What was looked for before, on this phone (decision 1135).
    @ViewBuilder private var earlier: some View {
        HStack(alignment: .firstTextBaseline) {
            Text("Recent searches").font(.heading).foregroundStyle(Ink.ink)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            Button("Clear") { withAnimation { model.forget(nil, app.library) } }
                .buttonStyle(QuietButton())
                .accessibilityLabel("Clear recent searches")
        }
        .paperRow()
        .listRowSeparator(.hidden)
        ForEach(model.recent, id: \.self) { search in
            Button {
                model.ask = search
            } label: {
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        if !search.words.isEmpty { Text(search.words).foregroundStyle(Ink.ink) }
                        if search.isNarrowed {
                            let narrowed = search.narrowedTo.joined(separator: " · ")
                            Text(narrowed)
                                .font(search.words.isEmpty ? .body : .meta)
                                .foregroundStyle(search.words.isEmpty ? Ink.ink : Ink.inkMuted)
                        }
                    }
                } icon: {
                    Image(systemName: "clock.arrow.circlepath").foregroundStyle(Ink.inkMuted)
                }
            }
            .paperRow()
            .topLine(search != model.recent.first)
            .endLine(search != model.recent.last)
            .swipeActions {
                Button("Remove", systemImage: "trash", role: .destructive) {
                    withAnimation { model.forget(search, app.library) }
                }
            }
        }
    }

    // MARK: What was found

    private static let local =
        String(
            localized:
                "Without a connection, only titles, highlights, notes and the texts on this \(ThisDevice.name) are searched."
        )

    @ViewBuilder private func state(isEmpty: Bool) -> some View {
        if let failure = model.failure {
            FailureView(failure: failure) { attempt += 1 }
        } else if !model.ask.isAsked {
            if model.ask.isNarrowed {
                NothingHere(
                    title: narrowedTitle,
                    symbol: "magnifyingglass", words: String(localized: "Type the words to look for."))
            } else if model.recent.isEmpty {
                NothingHere(
                    title: String(localized: "Search your library"), symbol: "magnifyingglass",
                    words: String(
                        localized: "Items, your highlights and notes, and the pages of the Encyclopedia."))
            }
        } else if model.results == nil {
            ProgressView("Searching…")
        } else if isEmpty {
            switch model.reach {
            case .needsConnection:
                NothingHere(
                    title: String(localized: "No connection"), symbol: "wifi.slash",
                    words: String(localized: "A Topic can be searched only with a connection."))
            case .phone:
                NothingHere(
                    title: String(localized: "Nothing found"), symbol: "magnifyingglass", words: Self.local)
            case .everything where model.ask.typed.isEmpty:
                NothingHere(
                    title: String(localized: "Nothing found"), symbol: "magnifyingglass",
                    words: String(localized: "No item is in all of these."))
            case .everything: ContentUnavailableView.search(text: model.ask.typed)
            }
        }
    }

    private var narrowedTitle: String {
        switch model.ask.kind {
        case .item: String(localized: "Search items")
        case .highlight: String(localized: "Search highlights")
        case .note: String(localized: "Search notes")
        case nil: String(localized: "Search your library")
        default: String(localized: "Search pages")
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
            // Found on the phone by its title, an item has no words beside that line.
            if !result.snippet.isEmpty {
                Text(marked(result.snippet, model.ask.typed))
                    .font(.label).foregroundStyle(Ink.inkReading).lines(4)
            }
        }
        .accessibilityElement(children: .combine)
        // The rows begin where the title and the field do, which the system keeps as wide as the window.
        .frame(maxWidth: Theme.readable, alignment: .leading)
    }

    private func kind(_ result: SearchResult) -> String {
        switch result.kind {
        case .highlight: String(localized: "Highlight")
        case .note: String(localized: "Your note")
        case .page: result.pageKind.map(kindWords) ?? String(localized: "Page")
        default: String(localized: "Item")
        }
    }

    /// The tests and the pictures open it on a search: `-search agents`.
    private static var first: SearchModel {
        let model = SearchModel()
        #if DEBUG
            model.ask.words = UserDefaults.standard.string(forKey: "search") ?? ""
        #endif
        return model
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

/// The first row of a list that is held to something, with what it is held to and the way back.
struct NarrowedRow: View {
    let words: String
    let clear: () -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(words)
                .font(.meta).foregroundStyle(Ink.inkMuted)
            Spacer(minLength: 8)
            Button("Clear") { withAnimation { clear() } }
                .buttonStyle(QuietButton())
                .accessibilityLabel("Clear the filter")
        }
        .paperRow()
        .listRowSeparator(.hidden)
        .selectionDisabled()
    }
}
