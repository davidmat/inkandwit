import SwiftUI

/// A page of the Encyclopedia, drawn as an article is, with a number for each source.
struct PageScreen: View {
    let id: String
    @Environment(AppModel.self) private var app

    var body: some View { PageReader(id: id, library: app.library) }
}

private struct PageReader: View {
    enum Sheet: Identifiable, Hashable {
        case source(String)
        case details, comments
        case comment(Passage?)
        var id: Self { self }
    }

    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var phase
    /// The title is out of sight, so the bar says it.
    @State private var isTitleAway = false
    @State private var model: PageModel
    @State private var page: ReaderPage
    @State private var sheet: Sheet?
    @Environment(\.hasRoom) private var hasRoom
    /// The heading a key went to last.
    @State private var headingAt: Int?
    /// The figure that was pressed.
    @State private var picture: PressedPicture?
    /// What a sheet leads to, once it is out of the way.
    @State private var led: LibraryPlace?

    init(id: String, library: Library) {
        _model = State(wrappedValue: PageModel(id: id, library: library))
        _page = State(wrappedValue: ReaderPage.make(api: library.api))
    }

    var body: some View {
        text
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .reportsBars()
            .handsOver(.page(model.id), model.page?.title)
            .onPaper()
            .navigationTitle(isTitleAway ? model.page?.title ?? "" : "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { bars }
            .putsTabBarAway()
            .keys(keys, follows: headingAt)
            .navigationDestination(item: $led) { $0.screen.environment(\.closes, nil) }
            .sheet(item: sheets) { sheet in
                NavigationStack { content(of: sheet) }
                    .partSheet()
            }
            .fullScreenCover(item: $picture) { PictureScreen(picture: $0, page: page) }
            .task(id: phase) {
                guard phase == .active else { return }
                listen()
                await open()
            }
            // The clock starts again with each comment and each reply.
            .task(id: Waiting(comments: model.waiting, isActive: phase == .active)) {
                if phase == .active { await model.watch() }
            }
            .onChange(of: model.page, initial: true) { draw() }
            // The Librarian answered a comment while the page was open.
            .sensoryFeedback(.success, trigger: model.waiting.count) { before, now in now < before }
            .onChange(of: model.waiting.count) { before, now in
                guard now < before else { return }
                let words: String = String(localized: "The Librarian answered your comment.")
                AccessibilityNotification.Announcement(words).post()
            }
            .onDisappear { page.quiet() }
    }

    /// Opens the page, and says so once it is there: at once, or when trying again found it.
    private func open() async {
        await model.load()
        await model.opened()
    }

    private struct Waiting: Equatable {
        var comments: [String]
        var isActive: Bool
    }

    @ViewBuilder private var text: some View {
        if model.page != nil {
            ReaderText(page: page).ignoresSafeArea().paperBehindBar()
        } else if let failure = model.failure {
            FailureView(failure: failure) { await open() }
        } else {
            ProgressView("Loading…")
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

    /// Its details stand beside their button where there is room, and the rest is a sheet.
    private var sheets: Binding<Sheet?> {
        Binding {
            hasRoom && sheet == .details ? nil : sheet
        } set: {
            sheet = $0
        }
    }

    private var beside: Binding<Bool> {
        Binding {
            hasRoom && sheet == .details
        } set: {
            if !$0, sheet == .details { sheet = nil }
        }
    }

    private var keys: [Key: Keys.Act] {
        guard let found = model.page else { return [:] }
        var keys = page.keys(finds: true)
        let isOpen = sheet == .details
        keys[.details] = .init(words: isOpen ? String(localized: "Hide Details") : nil, closes: isOpen) {
            sheet = sheet == .details ? nil : .details
        }
        if !found.headings.isEmpty {
            keys[.contents] = .init {
                let next = ((headingAt ?? -1) + 1) % found.headings.count
                headingAt = next
                page.show(heading: next)
            }
        }
        if found.mergedInto == nil { keys[.comment] = .init { page.view.onComment() } }
        keys[.comments] = .init(isOn: !found.comments.isEmpty) { sheet = .comments }
        keys[.original] = .init(words: String(localized: "Open on the Web")) { openOnTheWeb() }
        return keys
    }

    private func openOnTheWeb() {
        openURL(AppEnvironment.web.appending(path: "encyclopedia").appending(path: model.id))
    }

    private func go(_ place: LibraryPlace) {
        sheet = nil
        led = place
    }

    @ToolbarContentBuilder private var bars: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            if model.page != nil { LookButton(page: page) }
            Button("Details", systemImage: "info") { sheet = .details }
                .barSign()
                .disabled(model.page == nil)
                .popoverBeside(beside) {
                    NavigationStack { content(of: .details) }.partSheet()
                }
            Menu("More", systemImage: "ellipsis") {
                if model.page != nil { FindButton(page: page) }
                Button("Open on the web", systemImage: "safari") { openOnTheWeb() }
            }
            .barSign()
        }
        if let found = model.page {
            let headings = found.headings
            if headings.count >= Self.worthContents {
                ToolbarItem(placement: .bottomBar) { contents(headings) }
            }
            if !found.comments.isEmpty {
                ToolbarItem(placement: .bottomBar) {
                    let count = found.comments.count
                    let isWaiting = !model.waiting.isEmpty
                    // A number and a sign: in words it would read as a second Comment beside it.
                    Button {
                        sheet = .comments
                    } label: {
                        // No `Label`: the bar would show its sign alone, and read the number out as it is.
                        HStack(spacing: 6) {
                            Image(systemName: isWaiting ? "ellipsis.bubble" : "text.bubble")
                            Text("\(count)")
                        }
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(count == 1 ? "1 comment" : "\(count) comments")
                        .accessibilityValue(isWaiting ? "Waiting for the Librarian" : "")
                    }
                    .barSign()
                }
            }
            ToolbarSpacer(.flexible, placement: .bottomBar)
            ToolbarItem(placement: .bottomBar) {
                if let kept = found.mergedInto {
                    // Nobody writes on this page any more: what it said goes on there.
                    Button {
                        led = .page(kept)
                    } label: {
                        Text("Open the merged page").onFill()
                    }
                    .prominentGlass()
                } else {
                    Button {
                        sheet = .comment(nil)
                    } label: {
                        Text(String(localized: "Comment (action)", defaultValue: "Comment")).onFill()
                    }
                    .prominentGlass()
                }
            }
        }
    }

    /// From how many headings on a page has a list of them.
    private static let worthContents = 3

    private func contents(_ headings: [String]) -> some View {
        Menu {
            ForEach(Array(headings.enumerated()), id: \.offset) { index, heading in
                Button(heading) { page.show(heading: index) }
            }
        } label: {
            // A `Label` here would lose its words to who listens.
            Image(systemName: "list.bullet").accessibilityLabel("Contents")
        }
        .menuOrder(.fixed)
        .barSign()
    }

    private func listen() {
        page.view.offer = .comment
        page.onTitle = { isTitleAway = $0 }
        page.onLink = { openURL($0, prefersInApp: true) }
        page.onCite = { sheet = .source($0) }
        page.on.image = { picture = PressedPicture(src: $0, alt: $1) }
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
                note: found.standing
                    ?? (found.body.isEmpty
                        ? String(localized: "The Librarian has not written this page yet.") : nil),
                lede: found.summary.isEmpty ? nil : found.summary))
    }
}

extension ReaderPage {
    /// Brings a heading of an Encyclopedia page to the top, by its place among them.
    func show(heading index: Int) {
        Task {
            _ = try? await view.callAsyncJavaScript(
                "inkAndWit.heading(index)", arguments: ["index": index], contentWorld: .page)
        }
    }
}

/// The frame of each sheet over a page: its name, and the way to close it.
private struct PageSheet<Content: View>: View {
    let title: String
    /// Something typed in it is not sent or saved yet, which Close asks about first.
    var isUnsaved = false
    @ViewBuilder let content: Content

    @Environment(\.dismiss) private var dismiss
    @State private var asksToDiscard = false

    var body: some View {
        Form {
            Group { content }.foregroundStyle(Ink.inkReading).raisedRows()
        }
        .scrollDismissesKeyboard(.interactively)
        .onPaper()
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Close", systemImage: "xmark", role: .close) {
                    if isUnsaved { asksToDiscard = true } else { dismiss() }
                }
                .barSign().keyboardShortcut(.cancelAction)
                .confirmationDialog(
                    "What you wrote is not kept.", isPresented: $asksToDiscard,
                    titleVisibility: .visible
                ) {
                    Button("Discard", role: .destructive) { dismiss() }
                }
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
                label.multilineTextAlignment(.leading)
            }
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
        PageSheet(title: String(localized: "Source \(source.number)")) {
            if let citation = source.citation {
                if let said = citation.said { QuoteView(words: said, isMarked: true) }
                VStack(alignment: .leading, spacing: 4) {
                    Text(citation.title ?? String(localized: "Untitled")).font(.rowTitle).foregroundStyle(
                        Ink.ink)
                    Text(citation.standing).font(.meta).foregroundStyle(Ink.inkMuted)
                }
                if let place = citation.place(in: app.library.kept) {
                    Button("Open the item") { go(place) }.rowAction()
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
        PageSheet(title: String(localized: "Details")) {
            if let page = model.page {
                if let item = page.item {
                    Section(named: String(localized: "The item")) { row(item) }
                }
                if !page.related.isEmpty { Section(named: String(localized: "Related")) { related(page) } }
                Section {
                    notes(page)
                } header: {
                    GroupName(String(localized: "Your notes"))
                } footer: {
                    Text("Yours alone: the Librarian never reads or changes them.").groupWords()
                }
                if !page.sourceGroups.isEmpty {
                    Section(named: String(localized: "Sources")) { sources(page) }
                }
                if !page.revisions.isEmpty {
                    Section {
                        NavigationLink {
                            Revisions(model: model)
                        } label: {
                            LabeledContent("Revisions", value: "\(page.revisions.count)")
                        }
                    }
                }
                if !page.topicItems.isEmpty {
                    Section(named: String(localized: "In this Topic")) {
                        ForEach(page.topicItems) { row($0) }
                    }
                }
            }
        }
        .sheet(isPresented: $isAdding) { NavigationStack { NoteForm(model: model, note: nil) }.partSheet() }
        .sheet(item: $editing) { note in NavigationStack { NoteForm(model: model, note: note) }.partSheet() }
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
            ForEach(group.links) { link in
                Lead(place: .page(link.page.id), go: go) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(group.name).font(.meta).foregroundStyle(Ink.inkMuted)
                        Text(link.page.title).font(.rowTitle).foregroundStyle(Ink.ink)
                    }
                }
                .accessibilityHint(link.explanation)
            }
        }
    }

    @ViewBuilder private func notes(_ page: Page) -> some View {
        ForEach(page.notes) { note in
            Button {
                editing = note
            } label: {
                Text(note.body).font(.prose).multilineTextAlignment(.leading)
            }
            .accessibilityHint("Edits the note")
        }
        Button("Add a note to this page", systemImage: "plus") { isAdding = true }.rowAction()
    }

    private func sources(_ page: Page) -> some View {
        ForEach(page.sourceGroups) { group in
            Group {
                let first = group.sources.lazy.compactMap(\.citation).first
                Lead(place: first?.itemId.map { .item($0) }, go: go) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(group.title).font(.rowTitle).foregroundStyle(Ink.ink)
                        Text(
                            [numbers(group), first?.standing].compactMap { $0 }
                                .joined(separator: " · ")
                        )
                        .font(.meta).foregroundStyle(Ink.inkMuted)
                    }
                }
                if !group.passages.isEmpty {
                    DisclosureGroup(passages(group)) {
                        ForEach(group.passages) { source in
                            Lead(place: source.citation?.place(in: app.library.kept), go: go) {
                                Text(
                                    "\(source.number). \(source.citation?.said ?? String(localized: "A captured picture"))"
                                )
                                .font(.quote).lines(4)
                            }
                        }
                    }
                }
            }
        }
    }

    private func passages(_ group: SourceGroup) -> String {
        let count = group.passages.count
        return count == 1 ? String(localized: "1 passage") : String(localized: "\(count) passages")
    }

    private func numbers(_ group: SourceGroup) -> String {
        numberRuns(group.sources.map(\.number))
    }
}

/// How the page came to say what it says: each revision with why it was made, newest first.
private struct Revisions: View {
    let model: PageModel

    var body: some View {
        List {
            Section {
                ForEach(model.page?.revisions ?? [], id: \.revision) { revision in
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Revision \(revision.revision)").font(.rowTitle).foregroundStyle(Ink.ink)
                        if let reason = revision.reason {
                            Text(reason).font(.label).foregroundStyle(Ink.inkReading)
                        }
                        Text("\(revision.cause.words.firstLarge) · \(age(of: revision.createdAt))")
                            .font(.meta).foregroundStyle(Ink.inkMuted)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .raisedRows()
        }
        .onPaper()
        .navigationTitle("Revisions")
        .navigationBarTitleDisplayMode(.inline)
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

    /// What its field asks for.
    var asks: String {
        if kind == .question { return String(localized: "What do you want to know?") }
        if mark == .key { return String(localized: "What makes it a key point?") }
        if mark == .doubt { return String(localized: "What makes you doubt it?") }
        return String(localized: "What should the Librarian know or change?")
    }

    static let all = [
        CommentChoice(kind: .correction, words: String(localized: "Correction")),
        CommentChoice(kind: .suggestion, words: String(localized: "Suggestion")),
        CommentChoice(kind: .question, words: String(localized: "Question")),
        CommentChoice(kind: .mark, mark: .key, words: String(localized: "Mark as key")),
        CommentChoice(kind: .mark, mark: .doubt, words: String(localized: "Mark as doubtful")),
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
    @FocusState private var isTyping: Bool

    var body: some View {
        PageSheet(title: String(localized: "Comment"), isUnsaved: !trimmed.isEmpty) {
            if let passage, !isWhole {
                Section {
                    QuoteView(words: passage.quote, isMarked: true)
                    Button("Comment on the whole page instead") { isWhole = true }.rowAction()
                }
            }
            Section {
                Picker("Kind of comment", selection: $choice) {
                    ForEach(CommentChoice.all, id: \.self) { Text($0.words).tag($0) }
                }
                .pickerStyle(.menu)
                TextField(choice.asks, text: $words, axis: .vertical)
                    .lineLimit(4...12)
                    .focused($isTyping)
            } footer: {
                if let error {
                    Text(error).foregroundStyle(Ink.danger)
                } else if passage == nil || isWhole {
                    Text("On the whole page. Select a passage in the text to comment on it.")
                        .groupWords()
                }
            }
        }
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                SaveButton(
                    words: String(localized: "Send to the Librarian"), symbol: "arrow.up", isSaving: isSending
                ) {
                    send()
                }
                .disabled(isSending || trimmed.isEmpty)
            }
        }
        .interactiveDismissDisabled(!trimmed.isEmpty)
        .onAppear { isTyping = true }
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
        PageSheet(title: String(localized: "Comments")) {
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
        Section {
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
                TextField("Reply", text: $reply, axis: .vertical).lineLimit(1...5)
                // As in Chat, there once there is something to send.
                if !trimmed.isEmpty {
                    Button {
                        act {
                            try await model.reply(to: comment, trimmed)
                            reply = ""
                        }
                    } label: {
                        Label("Send the reply", systemImage: "arrow.up.circle.fill")
                            .labelStyle(.iconOnly)
                            .font(.title2)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .tint(Ink.action.color)
                }
            }
        } header: {
            GroupName(said)
        }
        .disabled(isBusy)
    }

    private var trimmed: String { reply.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var said: String {
        let kind =
            CommentChoice.all.first { $0.kind == comment.kind && $0.mark == comment.mark }?.words
            ?? kindWords(comment.kind.rawValue)
        return [
            kind, comment.author == "assistant" ? String(localized: "from an outside assistant") : nil,
            comment.state == .answered
                ? String(localized: "answered") : String(localized: "waiting for the Librarian"),
        ]
        .compactMap { $0 }.joined(separator: " · ")
    }

    private func author(_ message: CommentMessage) -> String {
        let name =
            message.author == "librarian"
            ? String(localized: "Librarian")
            : message.author == "owner" ? String(localized: "You") : String(localized: "Assistant")
        return [
            name, message.revision.map { String(localized: "revision \($0)") }, age(of: message.createdAt),
        ]
        .compactMap { $0 }.joined(separator: " · ")
    }

    private func move(_ move: CommentMove) -> some View {
        Beside(alignment: .firstTextBaseline) {
            Lead(place: move.shelf == nil ? nil : .item(move.itemId), go: go) {
                Text(said(move))
                    .foregroundStyle(move.undone ? Ink.inkMuted : Ink.ink)
            }
            // What was archived or marked as read and has been deleted since is not put back here.
            if !move.undone, move.shelf != nil || move.action == "move_to_deleted" {
                Button("Undo") { act { try await model.undo(move) } }
                    .buttonStyle(QuietButton())
                    .accessibilityLabel("Undo: \(move.title)")
            }
        }
        // Two buttons in one row of a list: each is pressed by itself.
        .buttonStyle(.borderless)
    }

    private func said(_ move: CommentMove) -> String {
        let words = "\(words(move.action)): \(move.title)"
        return move.undone ? String(localized: "Undone: \(words)") : words
    }

    private func words(_ action: String) -> String {
        switch action {
        case "archive_item": String(localized: "Archived")
        case "mark_done": String(localized: "Marked as read")
        case "move_to_deleted": String(localized: "Moved to Deleted")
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
        PageSheet(title: String(localized: "Your note"), isUnsaved: words != note?.body ?? "") {
            TextField("Your note", text: $words, axis: .vertical)
                .lineLimit(4...12)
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
                SaveButton(isSaving: isSaving) { save(trimmed) }.disabled(
                    trimmed == note?.body || trimmed.isEmpty)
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
