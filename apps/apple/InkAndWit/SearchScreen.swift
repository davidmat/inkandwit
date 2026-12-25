import SwiftUI

/// Search over items, highlights, notes and the pages of the Encyclopedia.
struct SearchScreen: View {
    @Environment(AppModel.self) private var app
    @State private var words = Self.asked
    @State private var results: [SearchResult]?
    @State private var failure: Failure?
    @State private var attempt = 0
    /// The API could not be reached, and these were found on the phone.
    @State private var isLocal = false

    var body: some View {
        NavigationStack {
            List {
                if isLocal, results?.isEmpty == false {
                    Text(Self.local)
                        .font(.meta)
                        .foregroundStyle(Ink.inkMuted)
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }
                ForEach(results ?? [], id: \.self) { result in
                    if let place = result.place {
                        NavigationLink(value: place) { row(result) }
                            .navigationLinkIndicatorVisibility(.hidden)
                            .listRowBackground(Color.clear)
                            .listRowSeparatorTint(Ink.hairline.color)
                            .listRowInsets(
                                EdgeInsets(
                                    top: 12, leading: Theme.margin, bottom: 12,
                                    trailing: Theme.margin))
                    }
                }
            }
            .listStyle(.plain)
            .onPaper()
            .overlay { state }
            .navigationTitle("Search")
            .libraryPlaces()
            .searchable(text: $words, prompt: "Items, highlights, notes and pages")
        }
        .task(id: "\(attempt) \(words)") { await search() }
        // What is found on the phone follows what the phone holds: its first reading may still run.
        .onChange(of: app.changes) {
            guard isLocal, results != nil else { return }
            results = app.library.kept.search(words)
        }
    }

    private static let local =
        "Without a connection, only titles, highlights and notes on this iPhone are searched."

    @ViewBuilder private var state: some View {
        if let failure {
            FailureView(failure: failure) { attempt += 1 }
        } else if let results, results.isEmpty {
            ContentUnavailableView {
                Text("Nothing found").font(.heading)
            } description: {
                Text(isLocal ? Self.local : "No item, highlight, note or page matches “\(words)”.")
                    .font(.label)
            }
            .foregroundStyle(Ink.ink)
        }
    }

    private func row(_ result: SearchResult) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(kind(result)).font(.meta).foregroundStyle(Ink.inkMuted)
            if let title = result.title {
                Text(title).font(.rowTitle).foregroundStyle(Ink.ink).lineLimit(2)
            }
            Text(result.snippet).font(.prose).foregroundStyle(Ink.inkReading).lineLimit(4)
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
        let asked = words.trimmingCharacters(in: .whitespacesAndNewlines)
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

    private static var asked: String {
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
