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
    @State private var path = NavigationPath()
    @State private var recent: [String] = []

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if asked.isEmpty, !recent.isEmpty { earlier }
                if isLocal, results?.isEmpty == false {
                    Text(Self.local)
                        .font(.meta)
                        .foregroundStyle(Ink.inkMuted)
                        .paperRow()
                        .listRowSeparator(.hidden)
                }
                ForEach(results ?? [], id: \.self) { result in
                    if let place = result.place {
                        NavigationLink(value: place) { row(result) }.paperRow()
                            .topLine(result != results?.first)
                    }
                }
            }
            .listStyle(.plain)
            .onPaper()
            .overlay { state }
            .navigationTitle("Search")
            .toolbarTitleDisplayMode(.inlineLarge)
            .libraryPlaces()
            .searchable(text: $words, prompt: "Items, highlights, notes and pages")
            .onSubmit(of: .search) { remember() }
        }
        .onAppear { recent = app.library.kept.searches }
        // A search that led somewhere is one to come back to.
        .onChange(of: path.count) { before, now in if before == 0, now > 0 { remember() } }
        .task(id: "\(attempt) \(words)") { await search() }
        // What is found on the phone follows what the phone holds: its first reading may still run.
        .onChange(of: app.changes) {
            guard isLocal, results != nil else { return }
            results = app.library.kept.search(words)
        }
    }

    private var asked: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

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
            .swipeActions {
                Button("Remove", systemImage: "trash", role: .destructive) { forget(search) }
            }
        }
    }

    private static let local =
        "Without a connection, only titles, highlights and notes on this iPhone are searched."

    @ViewBuilder private var state: some View {
        if let failure {
            FailureView(failure: failure) { attempt += 1 }
        } else if let results, results.isEmpty {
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

    private func row(_ result: SearchResult) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(kind(result)).font(.meta).foregroundStyle(Ink.inkMuted)
            if let title = result.title {
                Text(title).font(.rowTitle).foregroundStyle(Ink.ink).lines(2)
            }
            Text(result.snippet).font(.label).foregroundStyle(Ink.inkReading).lines(4)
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
            results = found
            isLocal = false
            failure = nil
        } catch let error as Failure where error.isOffline {
            guard !Task.isCancelled else { return }
            results = app.library.kept.search(asked)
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

extension SearchResult {
    /// What it opens: a page, or the item it is of, at the highlight.
    var place: LibraryPlace? {
        if kind == .page { return .page(id) }
        return itemId.map { .item($0, at: kind == .highlight ? id : nil) }
    }
}
