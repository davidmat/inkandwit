import SwiftUI

/// The Encyclopedia's home: finding a page by its name, the kinds of page, what changed last and
/// the Topics.
struct EncyclopediaView: View {
    @Environment(LibrarianModel.self) private var librarian
    @Environment(\.scenePhase) private var phase
    @FocusState private var isFinding: Bool

    private var model: EncyclopediaModel { librarian.encyclopedia }

    /// How many changed pages lead the home, as on the web.
    private static let changed = 6

    var body: some View {
        List {
            if let index = model.index, index.total != 0 {
                finder(index).paperRow().listRowSeparator(.hidden)
            }
            if model.isListing {
                if let kind = model.kind { chosen(kind) }
                pages
            } else if let index = model.index {
                home(index)
            }
        }
        .listStyle(.plain)
        .readableRows()
        .onPaper()
        .scrollDismissesKeyboard(.immediately)
        // A kind is chosen to look through its pages, which the keyboard would cover.
        .onChange(of: model.kind) { isFinding = false }
        .overlay { state }
        .refreshable {
            await model.load()
            if model.isListing { await model.loadPages() }
        }
        .task(id: phase) { if phase == .active { await model.load() } }
        .task(id: model.isListing) { if model.isListing { await model.loadPages() } }
    }

    /// Finding a page, in the list and not in the bar: a field there would push the Librarian's
    /// switch down, and the switch keeps its place (decision 1128).
    private func finder(_ index: EncyclopediaIndex) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                .accessibilityHidden(true)
            TextField("Find a page", text: Bindable(model).words)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .focused($isFinding)
            if !model.words.isEmpty {
                Button("Clear", systemImage: "xmark.circle.fill") { model.words = "" }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.borderless)
                    .tint(.secondary)
                    .frame(minWidth: 44, minHeight: 44)
            }
            Menu {
                kinds(index)
            } label: {
                Label(
                    "Kind of page",
                    systemImage: model.kind == nil
                        ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill"
                )
                .labelStyle(.iconOnly)
                .frame(minWidth: 44, minHeight: 44)
            }
            .tint(model.kind == nil ? Color.primary : Ink.link.color)
        }
        .padding(.leading, 14)
        .padding(.trailing, 4)
        .background(.fill.tertiary, in: .capsule)
    }

    private func kinds(_ index: EncyclopediaIndex) -> some View {
        Picker("Kind of page", selection: Bindable(model).kind) {
            Text("All (\(index.total))").tag(String?.none)
            ForEach(index.kinds.filter { $0.pages > 0 }, id: \.key) {
                Text("\($0.name) (\($0.pages))").tag(Optional($0.key))
            }
        }
    }

    /// The kind that is listed, by its name, and the way back to all of them: the sign in the field
    /// alone would only say that something is left out.
    private func chosen(_ kind: String) -> some View {
        Beside(alignment: .firstTextBaseline) {
            Text(model.name(of: kind)).font(.heading).foregroundStyle(Ink.ink)
                .accessibilityAddTraits(.isHeader)
            if let count = model.found?.count {
                Text(pagesWords(count)).font(.meta)
                    .foregroundStyle(Ink.inkMuted)
            }
            Spacer(minLength: 0)
            Button("All pages") { model.kind = nil }.buttonStyle(QuietButton())
        }
        .paperRow()
        .listRowSeparator(.hidden)
    }

    /// A question for Chat about what no page is named after. Words half typed there are kept.
    private func ask() {
        if librarian.chat.draft.trimmed.isEmpty {
            librarian.chat.draft = String(localized: "What does my library say about \(model.words.trimmed)?")
        }
        librarian.place = .chat
    }

    /// A row and no section's header: a plain list keeps a wide gap around one, as above Up next.
    private func heading(_ words: String, isFirst: Bool = false) -> some View {
        Text(words)
            .font(.heading)
            .foregroundStyle(Ink.ink)
            .padding(.top, isFirst ? 0 : 12)
            .accessibilityAddTraits(.isHeader)
            .paperRow()
            .listRowSeparator(.hidden)
    }

    @ViewBuilder private func home(_ index: EncyclopediaIndex) -> some View {
        if !index.recent.isEmpty {
            heading(String(localized: "Recent changes"), isFirst: true)
            ForEach(index.recent.prefix(Self.changed), id: \.page.id) { changed in
                PageRow(page: changed.page, said: said(changed))
            }
        }
        if !index.topics.isEmpty {
            heading(String(localized: "Topics"))
            ForEach(index.topics, id: \.page.id) { topic in
                PageRow(
                    page: topic.page,
                    said:
                        "\(itemsWords(topic.items)) · \(pagesWords(topic.pages.count))"
                )
            }
        }
        if index.recent.count > Self.changed {
            heading(String(localized: "Earlier changes"))
            ForEach(index.recent.dropFirst(Self.changed), id: \.page.id) { changed in
                PageRow(page: changed.page, said: said(changed), isShort: true)
            }
        }
    }

    /// What changed of a page this week, and when (decision 829).
    private func said(_ changed: EncyclopediaIndexRecent) -> String {
        let causes = changed.causes.isEmpty ? [changed.cause] : changed.causes
        return [
            model.name(of: changed.page.kind),
            // The newest of them: the page's own history has the rest.
            causes.first?.words,
            age(of: changed.createdAt),
        ]
        .compactMap { $0 }.joined(separator: " · ")
    }

    @ViewBuilder private var pages: some View {
        if let found = model.found {
            ForEach(found) { page in
                PageRow(
                    page: page,
                    said: [
                        model.kind == nil ? model.name(of: page.kind) : nil,
                        page.unreadOnly ? String(localized: "Rests on unread sources") : nil,
                    ].compactMap { $0 }.joined(separator: " · "))
            }
            if found.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("No page has this in its name. Search looks through what the pages say.")
                        .foregroundStyle(Ink.inkMuted)
                    if !model.words.trimmed.isEmpty {
                        Button("Search for “\(model.words.trimmed)”") {
                            Doorbell.shared.search(for: model.words.trimmed)
                        }
                        .buttonStyle(QuietButton())
                        Button("Ask the Librarian", action: ask).buttonStyle(QuietButton())
                    }
                }
                .paperRow()
                .listRowSeparator(.hidden)
            }
        } else if let failure = model.failure {
            FailureView(failure: failure) { await model.loadPages() }
                .frame(maxWidth: .infinity)
                .paperRow()
                .listRowSeparator(.hidden)
        } else {
            ProgressView("Loading…")
                .frame(maxWidth: .infinity)
                .paperRow()
                .listRowSeparator(.hidden)
        }
    }

    @ViewBuilder private var state: some View {
        if let index = model.index {
            if index.total == 0 {
                NothingHere(
                    title: String(localized: "Nothing written yet"), symbol: "text.book.closed",
                    words:
                        String(
                            localized:
                                "The Librarian writes here what your library knows, every sentence with its source. It grows as you save, highlight and finish what you read."
                        )
                )
            }
        } else if let failure = model.failure {
            FailureView(failure: failure) { await model.load() }
        } else {
            ProgressView("Loading…")
        }
    }
}

private func pagesWords(_ count: Int) -> String {
    count == 1 ? String(localized: "1 page") : String(localized: "\(count) pages")
}

struct PageRow: View {
    let page: PageSummary
    var said = ""
    /// Its name and its line alone.
    var isShort = false

    var body: some View {
        NavigationLink(value: LibraryPlace.page(page.id)) {
            VStack(alignment: .leading, spacing: 5) {
                Text(page.title).font(.rowTitle).foregroundStyle(Ink.ink).lines(2)
                if !isShort, !page.summary.isEmpty {
                    Text(page.summary).font(.meta).foregroundStyle(Ink.inkReading).lines(3)
                }
                if !said.isEmpty {
                    Text(said).font(.meta).foregroundStyle(Ink.inkMuted)
                }
            }
            .accessibilityElement(children: .combine)
        }
        .paperRow()
    }
}

extension PageRevisionCause {
    /// What a revision was, in plain words.
    var words: String {
        switch self {
        case .migration: String(localized: "carried over")
        case .source: String(localized: "written from the item")
        case .compile: String(localized: "new material added")
        case .upkeep: String(localized: "tidied up")
        case .comment: String(localized: "revised after your comment")
        case .chat: String(localized: "revised from Chat")
        case .deletion: String(localized: "a source was deleted")
        case .restore: String(localized: "put back as it was")
        case .split: String(localized: "after a split")
        case .merge: String(localized: "after a merge")
        default: String(localized: "revised")
        }
    }
}
