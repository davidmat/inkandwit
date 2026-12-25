import SwiftUI

/// One item as it is read: its text, its highlights and notes, and where the member is in it.
@Observable
final class ItemModel {
    let id: String
    private let library: Library
    private(set) var item: Item?
    private(set) var content: Data?
    private(set) var highlights: [Highlight] = []
    private(set) var notes: [Note] = []
    private(set) var failure: Failure?
    /// How far the text is read, as it scrolls.
    private(set) var fraction = 0.0
    /// Where the text was scrolled to, until it stays there.
    @ObservationIgnored private var scrolled: (offset: Int, fraction: Double)?

    init(id: String, library: Library) {
        self.id = id
        self.library = library
    }

    /// Reads the item as the phone has it.
    func read() {
        // One that left the library stays open until the reader is left.
        if let found = library.kept.item(id) { item = found }
        highlights = library.kept.highlights(id)
        notes = library.kept.notes(id)
    }

    /// Opens the item: from the phone at once, and from the API what the phone has not.
    func load() async {
        failure = nil
        read()
        if item == nil {
            // Found by a search before the phone knew of it.
            await library.sync()
            read()
        }
        fraction = item?.readingFraction ?? 0
        guard item != nil else {
            failure = library.failure ?? Failure(words: "This is not in your library.", status: 404)
            return
        }
        // Counts as a touch. A phone that is full can still read.
        try? library.make(.opened(item: id))
        while item?.isProcessing == true {
            guard (try? await Task.sleep(for: .seconds(3))) != nil else { return }
            await library.sync()
            read()
        }
        guard item?.status == .ready else { return }
        do {
            content = try await library.text(id)
        } catch let error as Failure {
            failure = error
        } catch {}
    }

    /// The note on a highlight, also when the highlight got the API's id since it was looked at.
    func note(on highlight: String) -> Note? {
        let id = library.kept.real(highlight)
        return notes.first { $0.targetType == .highlight && $0.targetId == id }
    }

    var shown: [ShownHighlight] {
        highlights.compactMap { highlight in
            highlight.position.map {
                ShownHighlight(
                    id: highlight.id, position: $0, hasNote: note(on: highlight.id) != nil)
            }
        }
    }

    func add(_ selection: Selection) throws -> Highlight {
        let made = Edit.newID()
        try change(.highlight(id: made, item: id, selection: selection))
        guard let highlight = highlights.first(where: { $0.id == made }) else {
            throw Failure.phoneFull
        }
        return highlight
    }

    func remove(_ highlight: Highlight) throws {
        try change(.removeHighlight(id: library.kept.real(highlight.id), item: id))
    }

    /// Writes the note of a highlight, or removes it when nothing is left of it.
    func write(_ body: String, on highlight: Highlight) throws {
        let body = body.trimmingCharacters(in: .whitespacesAndNewlines)
        if let note = note(on: highlight.id) {
            if body.isEmpty {
                try change(.removeNote(id: note.id, item: id))
            } else if body != note.body {
                try change(.editNote(id: note.id, item: id, body: body))
            }
        } else if !body.isEmpty {
            try change(
                .addNote(
                    id: Edit.newID(), highlight: library.kept.real(highlight.id), item: id,
                    body: body))
        }
    }

    private func change(_ edit: Edit) throws {
        try library.make(edit)
        read()
    }

    func place(offset: Int, fraction: Double, settled: Bool) {
        self.fraction = fraction
        scrolled = (offset, fraction)
        if settled { settle() }
    }

    /// Keeps the place: once the text stays where it is, and when the reader is left before that.
    func settle() {
        guard let (offset, fraction) = scrolled else { return }
        scrolled = nil
        try? library.make(.place(item: id, offset: offset, fraction: fraction))
        read()
    }
}

/// The reader. It knows an item by its id, so it opens from a list, a search or a link alike.
struct ItemScreen: View {
    let id: String
    /// The highlight it opens at, when a link was about one.
    var highlight: String?
    @Environment(AppModel.self) private var app

    var body: some View {
        ItemReader(id: id, highlight: highlight, library: app.library)
    }
}

private struct ItemReader: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @AppStorage("reading-size") private var size = TextSize.medium
    @State private var model: ItemModel
    @State private var page: ReaderPage
    @State private var opened: Highlight?
    @State private var showsDetails = false

    init(id: String, highlight: String?, library: Library) {
        _model = State(wrappedValue: ItemModel(id: id, library: library))
        let page = ReaderPage.make(api: library.api)
        page.opensAt = highlight
        _page = State(wrappedValue: page)
    }

    var body: some View {
        text
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Ink.paper.color.ignoresSafeArea())
            .navigationTitle("")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { bars }
            .toolbarVisibility(.hidden, for: .tabBar)
            .sheet(item: $opened) { highlight in
                HighlightSheet(model: model, highlight: highlight)
            }
            .sheet(isPresented: $showsDetails) {
                DetailsSheet(model: model) { highlight in
                    showsDetails = false
                    page.reveal(highlight.id)
                }
            }
            .task {
                listen()
                await model.load()
            }
            .onChange(of: app.changes) { model.read() }
            .onChange(of: model.content) { draw() }
            .onChange(of: model.shown) { page.show(model.shown) }
            .onChange(of: size) { page.resize(size) }
            .onDisappear {
                page.quiet()
                model.settle()
                // The list behind shows how far the member came.
                app.library.wasRead()
            }
    }

    @ViewBuilder private var text: some View {
        if model.content != nil {
            ReaderWebView(page: page)
                .ignoresSafeArea()
                .overlay(alignment: .top) { progress }
                .safeAreaInset(edge: .bottom) { original }
        } else if let failure = model.failure {
            FailureView(failure: failure) { await model.load() }
        } else if let item = model.item, item.status == .failed {
            VStack(spacing: 14) {
                Text(item.meta(showsShelf: false)).font(.label).foregroundStyle(Ink.danger)
                    .multilineTextAlignment(.center)
                original
            }
            .padding(24)
        } else {
            ProgressView(model.item?.isProcessing == true ? "Still being read…" : "Loading…")
                .font(.meta)
        }
    }

    private var progress: some View {
        GeometryReader { room in
            Ink.inkLine.color.frame(width: room.size.width * model.fraction, height: 3)
        }
        .frame(height: 3)
        .accessibilityElement()
        .accessibilityLabel("Read so far")
        .accessibilityValue("\(Int(model.fraction * 100)) percent")
    }

    /// What the app does not play or draw itself yet opens where it came from (part 4 of #58).
    @ViewBuilder private var original: some View {
        if let item = model.item, let url = URL(string: item.url), !item.isUpload,
            let words = words(for: item)
        {
            Button(words) { openURL(url) }.buttonStyle(FilledButton()).padding(.bottom, 8)
        }
    }

    private func words(for item: Item) -> String? {
        switch item.type {
        case .video: "Watch on \(item.place)"
        case .audio: "Listen on \(item.place)"
        case .pdf: "Open the PDF"
        default: item.status == .failed ? "Open the original" : nil
        }
    }

    @ToolbarContentBuilder private var bars: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button("Details", systemImage: "info.circle") { showsDetails = true }
                .disabled(model.item == nil)
            Menu("More", systemImage: "ellipsis") {
                Picker("Text size", selection: $size) {
                    ForEach(TextSize.allCases) { Text($0.words).tag($0) }
                }
                .pickerStyle(.menu)
                if let item = model.item {
                    if let url = URL(string: item.url), !item.isUpload {
                        ShareLink(item: url)
                        Button("Open the original", systemImage: "safari") { openURL(url) }
                    }
                    Button("Delete", systemImage: "trash", role: .destructive) {
                        if app.delete(item) { dismiss() }
                    }
                }
            }
        }
        ToolbarItemGroup(placement: .bottomBar) {
            if let item = model.item {
                ForEach(item.shelf.moves) { move in
                    // The primary move says what it does; the others are the shelves' own signs.
                    if move == item.shelf.moves.first {
                        Button(move.words) { go(item, move) }
                    } else {
                        Button(move.words, systemImage: move.symbol) { go(item, move) }
                    }
                    if move != item.shelf.moves.last { Spacer() }
                }
            }
        }
    }

    /// Done and Archive end the reading; any other move leaves the text open.
    private func go(_ item: Item, _ move: Move) {
        guard app.move(item, to: move.shelf) != nil else { return }
        model.read()
        if move == .done || move == .archive { dismiss() }
    }

    private func listen() {
        page.onPlace = { [weak model] in model?.place(offset: $0, fraction: $1, settled: $2) }
        page.onHighlight = { id in opened = model.highlights.first { $0.id == id } }
        page.onLink = { openURL($0) }
        page.view.onHighlight = { withNote in
            Task {
                guard let selection = await page.selected() else { return }
                do {
                    let made = try model.add(selection)
                    if withNote { opened = made }
                } catch {
                    app.say(error)
                }
            }
        }
    }

    private func draw() {
        guard let content = model.content, let item = model.item else { return }
        page.draw(
            content: content,
            head: PageHead(
                title: item.title, byline: item.byline, highlights: model.shown,
                offset: item.readingOffset, size: size.rawValue))
    }
}

/// A highlight, its note, and the way to remove it.
struct HighlightSheet: View {
    let model: ItemModel
    let highlight: Highlight

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(highlight.quote)
                        .font(.prose)
                        .foregroundStyle(Ink.markInk)
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Ink.mark, in: RoundedRectangle(cornerRadius: 10))
                    TextField("Your note", text: $note, axis: .vertical)
                        .font(.prose)
                        .lineLimit(3...10)
                        .padding(14)
                        .risoCard()
                    if let error { Text(error).font(.meta).foregroundStyle(Ink.danger) }
                }
                .padding(20)
            }
            .background(Ink.paper.color.ignoresSafeArea())
            .navigationTitle("Highlight")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Remove highlight", systemImage: "trash", role: .destructive) {
                        act { try model.remove(highlight) }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { act { try model.write(note, on: highlight) } }
                        .disabled(note == saved)
                }
            }
        }
        .presentationDetents([.medium, .large])
        // Words typed and not saved are not lost to a swipe.
        .interactiveDismissDisabled(note != saved)
        .onAppear { note = saved }
    }

    private var saved: String { model.note(on: highlight.id)?.body ?? "" }

    private func act(_ change: () throws -> Void) {
        do {
            try change()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// The item's details: what it says in short, why it matters, its Topics, and what was marked.
struct DetailsSheet: View {
    let model: ItemModel
    let reveal: (Highlight) -> Void

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var enrichment: ItemEnrichment?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    if let summary = enrichment?.summary {
                        part("Summary") { Text(summary).font(.prose) }
                    }
                    if let points = enrichment?.keyPoints, !points.isEmpty {
                        part("Key points") {
                            ForEach(points, id: \.self) { point in
                                Label {
                                    Text(point).font(.prose)
                                } icon: {
                                    Circle().fill(Ink.inkLine).frame(width: 6, height: 6)
                                }
                            }
                        }
                    }
                    if let why = enrichment?.whyItMatters {
                        part("Why it matters to you") { Text(why).font(.prose) }
                    }
                    if let topics = enrichment?.topics, !topics.isEmpty {
                        part("Topics") {
                            Text(topics.map(\.name).joined(separator: " · ")).font(.label)
                        }
                    }
                    part("Highlights and notes") { marks }
                }
                .foregroundStyle(Ink.inkReading)
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .background(Ink.paper.color.ignoresSafeArea())
            .navigationTitle("Details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .task {
            enrichment = await app.library.enrichment(model.id)
        }
    }

    @ViewBuilder private var marks: some View {
        if model.highlights.isEmpty {
            Text("Select words in the text to highlight them.")
                .font(.meta).foregroundStyle(Ink.inkMuted)
        }
        ForEach(model.highlights) { highlight in
            Button {
                reveal(highlight)
            } label: {
                VStack(alignment: .leading, spacing: 8) {
                    Text(highlight.quote.isEmpty ? "A captured picture" : highlight.quote)
                        .font(.quote)
                    if let note = model.note(on: highlight.id) {
                        Text(note.body).font(.label).foregroundStyle(Ink.ink)
                    }
                }
                .multilineTextAlignment(.leading)
                .padding(.leading, 14)
                .overlay(alignment: .leading) { Ink.pink.color.frame(width: 4) }
                .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
            .disabled(highlight.position == nil)
        }
    }

    private func part(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.heading).foregroundStyle(Ink.ink)
                .accessibilityAddTraits(.isHeader)
            content()
        }
    }
}
