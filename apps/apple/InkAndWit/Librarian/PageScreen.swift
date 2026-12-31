import SwiftUI

/// A page of the Encyclopedia, drawn as an article is, with a number for each source.
struct PageScreen: View {
    let id: String
    @Environment(AppModel.self) private var app

    var body: some View { PageReader(id: id, library: app.library) }
}

private struct PageReader: View {
    enum Sheet: Identifiable, Hashable {
        case source(String), details, comments
        case comment(Passage?)
        var id: Self { self }
    }

    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var phase
    @AppStorage("reading-size") private var size = TextSize.medium
    @State private var model: PageModel
    @State private var page: ReaderPage
    @State private var sheet: Sheet?
    /// What a sheet leads to, once it is out of the way.
    @State private var led: LibraryPlace?

    init(id: String, library: Library) {
        _model = State(wrappedValue: PageModel(id: id, library: library))
        _page = State(wrappedValue: ReaderPage.make(api: library.api))
    }

    var body: some View {
        text
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .onPaper()
            .navigationTitle("")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { bars }
            .toolbarVisibility(.hidden, for: .tabBar)
            .navigationDestination(item: $led) { $0.screen }
            .sheet(item: $sheet) { sheet in
                NavigationStack { content(of: sheet) }
                    .partSheet()
            }
            .task(id: phase) {
                guard phase == .active else { return }
                listen()
                await model.load()
            }
            // The clock starts again with each comment and each reply.
            .task(id: Waiting(comments: model.waiting, isActive: phase == .active)) {
                if phase == .active { await model.watch() }
            }
            .onChange(of: model.page, initial: true) { draw() }
            .onChange(of: size) { page.resize(size) }
            .onDisappear { page.quiet() }
    }

    private struct Waiting: Equatable {
        var comments: [String]
        var isActive: Bool
    }

    @ViewBuilder private var text: some View {
        if model.page != nil {
            ReaderWebView(page: page).ignoresSafeArea()
        } else if let failure = model.failure {
            FailureView(failure: failure) { await model.load() }
        } else {
            ProgressView("Loading…").font(.meta)
        }
    }

    @ViewBuilder private func content(of sheet: Sheet) -> some View {
        switch sheet {
        case .source(let id):
            if let source = model.page?.sources.first(where: { $0.id == id }) {
                SourceSheet(source: source, go: go)
            }
        case .details: PageDetails(model: model, go: go)
        case .comments: CommentsSheet(model: model, go: go)
        case .comment(let passage): CommentForm(model: model, passage: passage)
        }
    }

    private func go(_ place: LibraryPlace) {
        sheet = nil
        led = place
    }

    @ToolbarContentBuilder private var bars: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button("Details", systemImage: "info") { sheet = .details }
                .barSign()
                .disabled(model.page == nil)
            Menu("More", systemImage: "ellipsis") {
                Picker("Text size", selection: $size) {
                    ForEach(TextSize.allCases) { Text($0.words).tag($0) }
                }
                .pickerStyle(.menu)
                Button("Open on the web", systemImage: "safari") {
                    openURL(
                        AppEnvironment.web.appending(path: "encyclopedia").appending(path: model.id))
                }
            }
            .barSign()
        }
        if let found = model.page {
            if !found.comments.isEmpty {
                ToolbarItem(placement: .bottomBar) {
                    let count = found.comments.count
                    Button("\(count) \(count == 1 ? "comment" : "comments")") { sheet = .comments }
                        .barSign()
                }
            }
            ToolbarSpacer(.flexible, placement: .bottomBar)
            ToolbarItem(placement: .bottomBar) {
                Button {
                    sheet = .comment(nil)
                } label: {
                    Text("Comment").onFill()
                }
                .prominentGlass()
            }
        }
    }

    private func listen() {
        page.view.offer = .comment
        page.onLink = { openURL($0) }
        page.onCite = { sheet = .source($0) }
        page.view.onComment = {
            Task {
                // A word that comes twice names no passage: the comment is then on the whole page.
                sheet = .comment(await page.passage())
            }
        }
    }

    private func draw() {
        guard let found = model.page else { return }
        page.draw(
            PageBody(body: found.body, citations: found.citations),
            head: PageHead(
                title: found.title, byline: found.byline, highlights: [], offset: nil,
                size: size.rawValue,
                note: found.standing
                    ?? (found.body.isEmpty ? "The Librarian has not written this page yet." : nil),
                lede: found.summary.isEmpty ? nil : found.summary))
    }
}

/// The frame of each sheet over a page: its name, and the way to close it.
private struct PageSheet<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) { content }
                .foregroundStyle(Ink.inkReading)
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollDismissesKeyboard(.interactively)
        .onPaper()
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Close", systemImage: "xmark", role: .close) { dismiss() }.barSign()
            }
        }
    }
}

/// A row in a sheet that leads to a place in the app.
private struct Lead<Label: View>: View {
    let place: LibraryPlace?
    let go: (LibraryPlace) -> Void
    @ViewBuilder let label: Label

    var body: some View {
        if let place {
            Button {
                go(place)
            } label: {
                label
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        } else {
            label
        }
    }
}

/// What a sentence rests on, over the page it is in.
private struct SourceSheet: View {
    let source: PageSource
    let go: (LibraryPlace) -> Void

    @Environment(AppModel.self) private var app

    var body: some View {
        PageSheet(title: "Source \(source.number)") {
            if let citation = source.citation {
                if let said = citation.said { QuoteView(words: said, isMarked: true) }
                VStack(alignment: .leading, spacing: 4) {
                    Text(citation.title ?? "Untitled").font(.rowTitle).foregroundStyle(Ink.ink)
                    Text(citation.standing).font(.meta).foregroundStyle(Ink.inkMuted)
                }
                if let place = citation.place(in: app.library.kept) {
                    Button("Open the item") { go(place) }.buttonStyle(FilledButton())
                }
            } else {
                Text("This source is no longer in your library.").font(.prose)
            }
        }
    }
}

/// What belongs to a page beside its text: its item, the pages it is linked to, the member's own
/// notes, its sources by their item and, for a Topic, what is in it.
private struct PageDetails: View {
    let model: PageModel
    let go: (LibraryPlace) -> Void

    @Environment(AppModel.self) private var app
    @State private var editing: Note?
    @State private var isAdding = false

    var body: some View {
        PageSheet(title: "Details") {
            if let page = model.page {
                if let item = page.item {
                    part("The item") { row(item) }
                }
                if !page.related.isEmpty { part("Related") { related(page) } }
                part("Your notes") { notes(page) }
                if !page.sourceGroups.isEmpty { part("Sources") { sources(page) } }
                if !page.topicItems.isEmpty {
                    part("In this Topic") { ForEach(page.topicItems) { row($0) } }
                }
            }
        }
        .sheet(isPresented: $isAdding) { NavigationStack { NoteForm(model: model, note: nil) }.partSheet() }
        .sheet(item: $editing) { note in NavigationStack { NoteForm(model: model, note: note) }.partSheet() }
    }

    private func part(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.heading).foregroundStyle(Ink.ink).accessibilityAddTraits(.isHeader)
            content()
        }
    }

    private func row(_ item: Item) -> some View {
        Lead(place: .item(item.id), go: go) {
            VStack(alignment: .leading, spacing: 4) {
                Text(item.name).font(.rowTitle).foregroundStyle(Ink.ink)
                Text(item.meta(showsShelf: true)).font(.meta).foregroundStyle(Ink.inkMuted)
            }
        }
    }

    private func related(_ page: Page) -> some View {
        ForEach(page.related, id: \.name) { group in
            VStack(alignment: .leading, spacing: 0) {
                Text(group.name).font(.meta).foregroundStyle(Ink.inkMuted)
                ForEach(group.links) { link in
                    Lead(place: .page(link.page.id), go: go) {
                        Text(link.page.title).font(.label).foregroundStyle(Ink.link)
                    }
                    .accessibilityHint(link.explanation)
                }
            }
        }
    }

    @ViewBuilder private func notes(_ page: Page) -> some View {
        Text("Yours alone: the Librarian never reads or changes them.")
            .font(.meta).foregroundStyle(Ink.inkMuted)
        ForEach(page.notes) { note in
            Button {
                editing = note
            } label: {
                Text(note.body)
                    .font(.prose)
                    .multilineTextAlignment(.leading)
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .risoCard()
            }
            .buttonStyle(.plain)
            .accessibilityHint("Edits the note")
        }
        Button("Add a note to this page") { isAdding = true }.buttonStyle(QuietButton())
    }

    private func sources(_ page: Page) -> some View {
        ForEach(page.sourceGroups) { group in
            VStack(alignment: .leading, spacing: 6) {
                let first = group.sources.lazy.compactMap(\.citation).first
                Lead(place: first?.itemId.map { .item($0) }, go: go) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(group.title).font(.label).foregroundStyle(Ink.ink)
                        Text(
                            [numbers(group), first?.standing].compactMap { $0 }
                                .joined(separator: " · ")
                        )
                        .font(.meta).foregroundStyle(Ink.inkMuted)
                    }
                }
                if !group.passages.isEmpty {
                    DisclosureGroup("\(group.passages.count) \(group.passages.count == 1 ? "passage" : "passages")") {
                        ForEach(group.passages) { source in
                            Lead(place: source.citation?.place(in: app.library.kept), go: go) {
                                Text("\(source.number). \(source.citation?.said ?? "A captured picture")")
                                    .font(.quote).lineLimit(4)
                            }
                        }
                    }
                    .font(.label)
                    .tint(Ink.link.color)
                }
            }
        }
    }

    private func numbers(_ group: SourceGroup) -> String {
        numberRuns(group.sources.map(\.number))
    }
}

/// Numbers as they are said together: "1 to 3, 7" (`numberRuns` in the web app).
func numberRuns(_ numbers: [Int]) -> String {
    let runs = numbers.sorted().reduce(into: [ClosedRange<Int>]()) { runs, number in
        if let last = runs.last, number <= last.upperBound + 1 {
            runs[runs.count - 1] = last.lowerBound...max(number, last.upperBound)
        } else {
            runs.append(number...number)
        }
    }
    return runs.map { run in
        switch run.count {
        case 1: "\(run.lowerBound)"
        case 2: "\(run.lowerBound), \(run.upperBound)"
        default: "\(run.lowerBound)–\(run.upperBound)"
        }
    }
    .joined(separator: ", ")
}

/// The kinds of comment, in the web app's words.
private struct CommentChoice: Hashable {
    var kind: CommentKind
    var mark: CommentMark?
    var words: String

    static let all = [
        CommentChoice(kind: .correction, words: "Correction"),
        CommentChoice(kind: .suggestion, words: "Suggestion"),
        CommentChoice(kind: .question, words: "Question"),
        CommentChoice(kind: .mark, mark: .key, words: "Mark as key"),
        CommentChoice(kind: .mark, mark: .doubt, words: "Mark as doubtful"),
    ]
}

/// A comment to the Librarian, on a passage or on the whole page.
private struct CommentForm: View {
    let model: PageModel
    let passage: Passage?

    @Environment(\.dismiss) private var dismiss
    @State private var choice = CommentChoice.all[0]
    @State private var words = ""
    @State private var isWhole = false
    @State private var isSending = false
    @State private var error: String?

    var body: some View {
        PageSheet(title: "Comment") {
            if let passage, !isWhole {
                VStack(alignment: .leading, spacing: 4) {
                    QuoteView(words: passage.quote, isMarked: true)
                    Button("Comment on the whole page instead") { isWhole = true }
                        .buttonStyle(QuietButton())
                }
            } else {
                Text("On the whole page. Select a passage in the text to comment on it.")
                    .font(.meta).foregroundStyle(Ink.inkMuted)
            }
            Picker("Kind of comment", selection: $choice) {
                ForEach(CommentChoice.all, id: \.self) { Text($0.words).tag($0) }
            }
            .pickerStyle(.menu)
            .font(.label)
            TextField(
                "What should the Librarian know or change?", text: $words, axis: .vertical
            )
            .font(.prose)
            .lineLimit(4...12)
            .padding(14)
            .field()
            if let error { Text(error).font(.meta).foregroundStyle(Ink.danger) }
            Button(isSending ? "Sending…" : "Send to the Librarian") { send() }
                .buttonStyle(FilledButton())
                .disabled(isSending || trimmed.isEmpty)
        }
        .interactiveDismissDisabled(!trimmed.isEmpty)
    }

    private var trimmed: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func send() {
        isSending = true
        error = nil
        Task {
            defer { isSending = false }
            do {
                try await model.comment(
                    NewComment(
                        kind: choice.kind, mark: choice.mark, body: trimmed,
                        passage: isWhole ? nil : passage))
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }
}

/// The comments on a page, each with the Librarian's answers and what it moved for them.
private struct CommentsSheet: View {
    let model: PageModel
    let go: (LibraryPlace) -> Void

    var body: some View {
        PageSheet(title: "Comments") {
            ForEach(model.page?.comments ?? []) { CommentThread(model: model, comment: $0, go: go) }
        }
    }
}

private struct CommentThread: View {
    let model: PageModel
    let comment: PageComment
    let go: (LibraryPlace) -> Void

    @State private var reply = ""
    @State private var isBusy = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(said).font(.meta).foregroundStyle(Ink.inkMuted)
            if let quote = comment.quote {
                QuoteView(words: quote)
                if !comment.anchored {
                    Text("No longer in the page.").font(.meta).foregroundStyle(Ink.inkMuted)
                }
            }
            ForEach(comment.messages) { message in
                VStack(alignment: .leading, spacing: 4) {
                    Text(author(message)).font(.meta).foregroundStyle(Ink.inkMuted)
                    if message.author == "librarian" {
                        ChatText(message.body)
                    } else {
                        Text(message.body).font(.prose)
                    }
                }
            }
            ForEach(comment.moves, id: \.activityId) { move($0) }
            if let error { Text(error).font(.meta).foregroundStyle(Ink.danger) }
            HStack(spacing: 8) {
                TextField("Reply", text: $reply, axis: .vertical).font(.label).lineLimit(1...5)
                    .frame(minHeight: 44)
                Button("Send") {
                    act {
                        try await model.reply(to: comment, trimmed)
                        reply = ""
                    }
                }
                .buttonStyle(QuietButton())
                .disabled(trimmed.isEmpty)
                .accessibilityLabel("Send the reply")
            }
        }
        .disabled(isBusy)
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .risoCard()
        .accessibilityElement(children: .contain)
    }

    private var trimmed: String { reply.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var said: String {
        let kind =
            CommentChoice.all.first { $0.kind == comment.kind && $0.mark == comment.mark }?.words
            ?? kindWords(comment.kind.rawValue)
        return [
            kind, comment.author == "assistant" ? "from an outside assistant" : nil,
            comment.state == .answered ? "answered" : "waiting for the Librarian",
        ]
        .compactMap { $0 }.joined(separator: " · ")
    }

    private func author(_ message: CommentMessage) -> String {
        let name =
            message.author == "librarian"
            ? "Librarian" : message.author == "owner" ? "You" : "Assistant"
        return message.revision.map { "\(name) · revision \($0)" } ?? name
    }

    private func move(_ move: CommentMove) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Lead(place: move.shelf == nil ? nil : .item(move.itemId), go: go) {
                Text("\(move.undone ? "Undone: " : "")\(words(move.action)): \(move.title)")
                    .font(.label).foregroundStyle(move.undone ? Ink.inkMuted : Ink.ink)
            }
            // What was archived or marked Done and has been deleted since is not put back here.
            if !move.undone, move.shelf != nil || move.action == "move_to_deleted" {
                Button("Undo") { act { try await model.undo(move) } }
                    .buttonStyle(QuietButton())
                    .accessibilityLabel("Undo: \(move.title)")
            }
        }
    }

    private func words(_ action: String) -> String {
        switch action {
        case "archive_item": "Archived to the Stacks"
        case "mark_done": "Marked Done"
        case "move_to_deleted": "Moved to Deleted"
        default: kindWords(action)
        }
    }

    private func act(_ change: @escaping () async throws -> Void) {
        guard !isBusy else { return }
        isBusy = true
        error = nil
        Task {
            defer { isBusy = false }
            do { try await change() } catch { self.error = error.localizedDescription }
        }
    }
}

/// A note of the member's on a page. Emptied, it is removed.
private struct NoteForm: View {
    let model: PageModel
    let note: Note?

    @Environment(\.dismiss) private var dismiss
    @State private var words = ""
    @State private var isSaving = false
    @State private var error: String?

    var body: some View {
        PageSheet(title: "Your note") {
            TextField("Your note", text: $words, axis: .vertical)
                .font(.prose)
                .lineLimit(4...12)
                .padding(14)
                .field()
            if let error { Text(error).font(.meta).foregroundStyle(Ink.danger) }
        }
        .toolbar {
            if note != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Remove note", systemImage: "trash", role: .destructive) { save("") }
                        .barSign()
                }
            }
            ToolbarItem(placement: .confirmationAction) {
                SaveButton(isSaving: isSaving) { save(trimmed) }.disabled(trimmed == note?.body || trimmed.isEmpty)
            }
        }
        .disabled(isSaving)
        .interactiveDismissDisabled(words != note?.body ?? "")
        .onAppear { words = note?.body ?? "" }
    }

    private var trimmed: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func save(_ words: String) {
        isSaving = true
        error = nil
        Task {
            defer { isSaving = false }
            do {
                try await model.write(words, over: note)
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }
}
