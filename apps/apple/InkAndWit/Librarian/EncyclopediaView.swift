import SwiftUI

/// The Encyclopedia's home: finding a page by its name, the kinds of page, what changed last and
/// the Topics.
struct EncyclopediaView: View {
    @Environment(LibrarianModel.self) private var librarian
    @Environment(\.scenePhase) private var phase

    private var model: EncyclopediaModel { librarian.encyclopedia }

    /// How many changed pages lead the home, as on the web.
    private static let changed = 6

    var body: some View {
        List {
            if model.index?.total != 0, model.index != nil {
                Group {
                    find
                    kinds
                }
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            }
            if model.isListing {
                pages
            } else if let index = model.index {
                home(index)
            }
        }
        .listStyle(.plain)
        .onPaper()
        .scrollDismissesKeyboard(.immediately)
        .overlay { state }
        .refreshable {
            await model.load()
            if model.isListing { await model.loadPages() }
        }
        .task(id: phase) { if phase == .active { await model.load() } }
        .task(id: model.isListing) { if model.isListing { await model.loadPages() } }
    }

    private var find: some View {
        @Bindable var model = librarian.encyclopedia
        return HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(Ink.inkMuted)
                .accessibilityHidden(true)
            TextField("Find a page by its name", text: $model.words)
                .font(.label)
                .autocorrectionDisabled()
                .submitLabel(.done)
            if !model.words.isEmpty {
                Button("Clear", systemImage: "xmark.circle.fill") { model.words = "" }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.borderless)
                    .foregroundStyle(Ink.inkMuted)
                    .frame(minWidth: 44, minHeight: 44)
            }
        }
        .padding(.leading, 14)
        .frame(minHeight: 48)
        .risoCard()
        .listRowInsets(EdgeInsets(top: 8, leading: Theme.margin, bottom: 4, trailing: Theme.margin))
    }

    private var kinds: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                chip("All", model.index?.total ?? 0, kind: nil)
                ForEach(model.index?.kinds.filter { $0.pages > 0 } ?? [], id: \.key) {
                    chip($0.name, $0.pages, kind: $0.key)
                }
            }
            .padding(.horizontal, Theme.margin)
        }
        .scrollIndicators(.hidden)
        .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 8, trailing: 0))
    }

    private func chip(_ name: String, _ count: Int, kind: String?) -> some View {
        let isChosen = model.kind == kind
        return Button {
            model.kind = kind
        } label: {
            Text("\(name) \(count)")
                .font(.label)
                .foregroundStyle(isChosen ? Ink.onAction : Ink.ink)
                .padding(.horizontal, 14)
                .frame(minHeight: 36)
                .background(isChosen ? Ink.action.color : .clear, in: Capsule())
                .overlay(Capsule().strokeBorder(Ink.inkLine, lineWidth: 1.5))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }

    @ViewBuilder private func home(_ index: EncyclopediaIndex) -> some View {
        if !index.recent.isEmpty {
            heading("Recent changes")
            ForEach(index.recent.prefix(Self.changed), id: \.page.id) { changed in
                PageRow(page: changed.page, said: said(changed))
            }
        }
        if !index.topics.isEmpty {
            heading("Topics")
            ForEach(index.topics, id: \.page.id) { topic in
                let pages = topic.pages.count
                PageRow(
                    page: topic.page,
                    said:
                        "\(topic.items) \(topic.items == 1 ? "item" : "items") · \(pages) \(pages == 1 ? "page" : "pages")"
                )
            }
        }
        if index.recent.count > Self.changed {
            heading("Earlier changes")
            ForEach(index.recent.dropFirst(Self.changed), id: \.page.id) { changed in
                PageRow(page: changed.page, said: said(changed), isShort: true)
            }
        }
    }

    private func heading(_ words: String) -> some View {
        Text(words)
            .font(.heading)
            .foregroundStyle(Ink.ink)
            .accessibilityAddTraits(.isHeader)
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
            .listRowInsets(
                EdgeInsets(top: 16, leading: Theme.margin, bottom: 4, trailing: Theme.margin))
    }

    /// What changed of a page this week, and when (decision 829).
    private func said(_ changed: EncyclopediaIndexRecent) -> String {
        let causes = changed.causes.isEmpty ? [changed.cause] : changed.causes
        return [
            model.name(of: changed.page.kind),
            causes.map(\.words).joined(separator: ", "),
            changed.changes > 1 ? "\(changed.changes) changes this week" : nil,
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
                        page.unreadOnly ? "Rests on unread sources" : nil,
                    ].compactMap { $0 }.joined(separator: " · "))
            }
            if found.isEmpty {
                Text("No page has this in its name. Search looks through what the pages say.")
                    .font(.label)
                    .foregroundStyle(Ink.inkMuted)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }
        } else if let failure = model.failure {
            FailureView(failure: failure) { await model.loadPages() }
                .frame(maxWidth: .infinity)
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
        } else {
            ProgressView("Loading…").font(.meta)
                .frame(maxWidth: .infinity)
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
        }
    }

    @ViewBuilder private var state: some View {
        if let index = model.index {
            if index.total == 0 {
                ContentUnavailableView {
                    Text("Nothing written yet").font(.heading)
                } description: {
                    Text(
                        "The Librarian writes here what your library knows, every sentence with its source. It grows as you save, highlight and finish what you read."
                    )
                    .font(.label)
                }
                .foregroundStyle(Ink.ink)
            }
        } else if let failure = model.failure {
            FailureView(failure: failure) { await model.load() }
        } else {
            ProgressView("Loading…").font(.meta)
        }
    }
}

struct PageRow: View {
    let page: PageSummary
    var said = ""
    /// Its name and its line alone.
    var isShort = false

    var body: some View {
        NavigationLink(value: LibraryPlace.page(page.id)) {
            VStack(alignment: .leading, spacing: 5) {
                Text(page.title).font(.rowTitle).foregroundStyle(Ink.ink).lineLimit(2)
                if !isShort, !page.summary.isEmpty {
                    Text(page.summary).font(.meta).foregroundStyle(Ink.inkReading).lineLimit(3)
                }
                if !said.isEmpty {
                    Text(said).font(.meta).foregroundStyle(Ink.inkMuted)
                }
            }
            .accessibilityElement(children: .combine)
        }
        .navigationLinkIndicatorVisibility(.hidden)
        .listRowBackground(Color.clear)
        .listRowSeparatorTint(Ink.hairline.color)
        .listRowInsets(EdgeInsets(top: 12, leading: Theme.margin, bottom: 12, trailing: Theme.margin))
    }
}

extension PageRevisionCause {
    /// What a revision was, in plain words.
    var words: String {
        switch self {
        case .migration: "carried over"
        case .source: "written from the item"
        case .compile: "new material added"
        case .upkeep: "tidied up"
        case .comment: "revised after your comment"
        case .chat: "revised from Chat"
        case .deletion: "a source was deleted"
        case .restore: "a source was restored"
        case .split: "after a split"
        case .merge: "after a merge"
        default: "revised"
        }
    }
}
