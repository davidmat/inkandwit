import SwiftUI

/// One entry as it is read: what its feed sent, or its page.
@Observable
final class EntryModel {
    let id: String
    private let library: Library
    private(set) var entry: Entry?
    private(set) var source: SyncSource?
    private(set) var text: Data?
    /// What the text shown says of itself: which version it is, and whether there is another.
    private(set) var said: EntryContent?
    private(set) var isReadingPage = false
    private(set) var failure: Failure?
    private var wasOpened = false
    /// Which version was asked for last: an answer to an earlier question is kept and not shown.
    private var asked = 0

    init(id: String, library: Library) {
        self.id = id
        self.library = library
    }

    func read() {
        // One that left Feeds stays open until the reader is left.
        if let found = library.kept.entry(id) { entry = found }
        if let entry, let found = library.kept.source(entry.sourceId) { source = found }
    }

    /// Opens the entry with the version its source says (decision 432): from the phone at once,
    /// and from the API what the phone has not. While its page is read the feed's text is shown.
    func load() async {
        failure = nil
        read()
        if entry == nil {
            // Opened before the phone knew of it, as an item is.
            await library.sync()
            read()
        }
        guard let entry else {
            failure =
                library.failure
                ?? Failure(words: String(localized: "This entry is not in Feeds any more."), status: 404)
            return
        }
        let first = source?.content ?? .auto
        let isPage = first == .page || (first == .auto && entry.contentKind != .full)
        let origin: ContentOrigin = isPage ? .page : .feed
        if let kept = library.kept.text(id, origin) {
            show(kept)
            if !isPage { await freshen() }
            return
        }
        guard isPage else {
            await ask(origin: "auto")
            return
        }
        if let feed = library.kept.text(id, .feed) { show(feed) }
        isReadingPage = true
        defer { isReadingPage = false }
        async let page: Void = ask(origin: "auto")
        if text == nil, let feed = try? await library.readEntry(id, origin: "feed"), isReadingPage,
            text == nil
        {
            show(feed)
        }
        await page
    }

    /// The feed may have sent the text again since it was kept.
    private func freshen() async {
        let mine = asked
        guard let found = try? await library.readEntry(id, origin: "feed"), mine == asked,
            found != text
        else { return }
        show(found)
    }

    /// The other version: what the feed sent, or the page.
    func change(to origin: ContentOrigin) async {
        guard said?.origin != origin else { return }
        if let kept = library.kept.text(id, origin) {
            asked += 1
            failure = nil
            isReadingPage = false
            show(kept)
            return
        }
        isReadingPage = origin == .page
        await ask(origin: origin.rawValue)
        isReadingPage = false
    }

    private func ask(origin: String) async {
        asked += 1
        let mine = asked
        failure = nil
        do {
            let found = try await library.readEntry(id, origin: origin)
            if mine == asked { show(found) }
        } catch let error as Failure {
            // With a text to read, why the other is not there is said over it.
            if mine == asked { failure = error }
        } catch {}
    }

    private func show(_ text: Data) {
        guard let said = EntryContent(text) else {
            failure = .unanswered(200)
            return
        }
        self.text = text
        self.said = said
        // Opening it is reading it.
        if entry?.isRead == false, !wasOpened { try? library.make(.readEntry(id: id, read: true)) }
        wasOpened = true
        read()
    }

    /// The address of the page, when it could not be read here and the note says so.
    var unread: String? {
        guard !isReadingPage, said?.origin == .feed, failure != nil || said?.pageError != nil
        else { return nil }
        return entry?.url
    }

    /// What stands between the title and the text, when there is something to say.
    var note: String? {
        if isReadingPage { return String(localized: "Reading the full page…") }
        if let failure {
            return said?.origin == .page
                ? String(localized: "What the feed sent could not be read. \(failure.words)")
                : String(localized: "The full page could not be read. \(failure.words)")
        }
        if let why = said?.pageError, said?.origin == .feed {
            return String(localized: "The full page could not be read. \(pageWords(why))")
        }
        return nil
    }
}

struct EntryScreen: View {
    let id: String
    /// The list it was opened from, whose entries are read one after the other.
    var order: (any ReadingOrder)?
    @Environment(AppModel.self) private var app

    var body: some View {
        Stepping(first: id, order: order) { id, steps in
            EntryReader(id: id, steps: steps, library: app.library)
        }
    }
}

private struct EntryReader: View {
    let steps: Steps
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL
    /// The title is out of sight, so the bar says it.
    @State private var isTitleAway = false
    /// The member reads on, and the bar at the bottom steps aside.
    @State private var isReadingOn = false
    @State private var model: EntryModel
    @State private var page: ReaderPage
    /// A video of YouTube in the text, which plays above it.
    @State private var player: Player?
    /// The picture that was pressed.
    @State private var picture: PressedPicture?

    init(id: String, steps: Steps, library: Library) {
        self.steps = steps
        _model = State(wrappedValue: EntryModel(id: id, library: library))
        _page = State(
            wrappedValue: ReaderPage.make(
                api: library.api, keeper: .init(library.files.pictures, of: id)))
    }

    var body: some View {
        VStack(spacing: 0) {
            if let player { PlayerPanel(player: player, close: close) }
            text.frame(maxWidth: .infinity, maxHeight: .infinity)
                .steps(steps, pull: page.pull)
        }
        .reportsBars()
        .onPaper()
        .navigationTitle(isTitleAway ? model.entry?.name ?? "" : "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { bars }
        .putsTabBarAway()
        .keys(keys, follows: [steps.before?.id, steps.after?.id])
        .toolbarVisibility(isReadingOn ? .hidden : .automatic, for: .bottomBar)
        .fullScreenCover(item: $picture) { PictureScreen(picture: $0, page: page) }
        .task {
            page.view.uiDelegate = page
            page.onReadingOn = { isOn in withAnimation(.snappy) { isReadingOn = isOn } }
            page.onSave = { [app] url in Task { await app.saveLink(url) } }
            page.onStep = steps.go
            page.onTitle = { isTitleAway = $0 }
            page.onLink = { openURL($0, prefersInApp: true) }
            page.onMoved = { [weak page = page, app] in app.offerWayBack($0, in: page) }
            page.on.playing = {
                player?.pause()
                app.endListening(another: true)
            }
            page.on.image = { picture = PressedPicture(src: $0, alt: $1) }
            page.on.video = { [weak page = page, app] src, id, second in
                player?.stop()
                player = Player(
                    .youtube(id), src: src, title: model.entry?.name ?? "", artist: "",
                    from: second, starts: true,
                    onStart: {
                        page?.pause()
                        app.endListening(another: true)
                    })
            }
            // An entry is not in the library yet, so nothing in it can be marked (decision 441).
            page.view.offer = .nothing
            await model.load()
        }
        .onChange(of: app.changes) { model.read() }
        .onChange(of: steps.after, initial: true) { page.foot(steps.after?.name) }
        .onChange(of: model.text) { draw() }
        .onChange(of: model.note) { page.note(model.note, page: model.unread) }
        .onDisappear {
            page.quiet()
            close()
        }
    }

    @ViewBuilder private var text: some View {
        if model.text != nil {
            ReaderText(page: page)
                .ignoresSafeArea(edges: player == nil ? .all : [.horizontal, .bottom])
                .paperBehindBar()
        } else if let failure = model.failure {
            VStack(spacing: 0) {
                FailureView(failure: failure) { await model.load() }
                if let url {
                    Button("Open the original") { openURL(url, prefersInApp: true) }.padding(.bottom, 24)
                }
            }
        } else {
            ProgressView("Loading…")
        }
    }

    private var keys: [Key: Keys.Act] {
        var keys = steps.keys
        if model.text != nil { keys.merge(page.keys(finds: true)) { $1 } }
        keys.merge(page.keys(of: url, openURL)) { $1 }
        if let entry = model.entry {
            keys[.read] = .init(words: entry.isRead ? String(localized: "Mark as Unread") : nil) {
                app.mark(entry, read: !entry.isRead)
            }
            keys[.save] = .init(isOn: !entry.isSaved) { app.save(entry) }
        }
        if let said = model.said {
            let isPage = said.origin == .page
            keys[.other] = .init(
                words: isPage
                    ? String(localized: "Show What the Feed Sent") : String(localized: "Show the Full Page"),
                isOn: isPage ? said.feed : said.page != "failed"
            ) { Task { await model.change(to: isPage ? .feed : .page) } }
        }
        return keys
    }

    private func close() {
        player?.stop()
        player = nil
    }

    private var url: URL? { model.entry.flatMap { URL(string: $0.url) } }

    @ToolbarContentBuilder private var bars: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            if model.text != nil { LookButton(page: page) }
            Menu("More", systemImage: "ellipsis") {
                StepButtons(steps: steps)
                if model.text != nil { FindButton(page: page) }
                if let said = model.said {
                    Picker(
                        "Version",
                        selection: Binding(
                            get: { said.origin },
                            set: { origin in Task { await model.change(to: origin) } })
                    ) {
                        if said.feed || said.origin == .feed {
                            Text("As the feed sent it").tag(ContentOrigin.feed)
                        }
                        if said.page != "failed" || said.origin == .page {
                            Text("The full page").tag(ContentOrigin.page)
                        }
                    }
                    .pickerStyle(.inline)
                }
                if let url {
                    ShareLink(item: url)
                    Button("Open the original", systemImage: "safari") {
                        openURL(url, prefersInApp: true)
                    }
                }
            }
            .barSign()
        }
        if let entry = model.entry {
            ToolbarItem(placement: .bottomBar) {
                Button(entry.isRead ? "Mark as unread" : "Mark as read") {
                    app.mark(entry, read: !entry.isRead)
                }
                .barSign()
            }
            ToolbarSpacer(.flexible, placement: .bottomBar)
            if let item = entry.itemId, entry.isSaved {
                ToolbarItem(placement: .bottomBar) {
                    NavigationLink("Open in the library", value: LibraryPlace.item(item)).barSign()
                }
            } else if entry.isSaved {
                ToolbarItem(placement: .bottomBar) {
                    Text("Saved").foregroundStyle(Ink.success).padding(.horizontal, 8)
                }
            } else {
                ToolbarItem(placement: .bottomBar) {
                    Button {
                        app.save(entry)
                    } label: {
                        Text("Save").onFill()
                    }
                    .prominentGlass()
                }
            }
        }
    }

    private func draw() {
        guard let text = model.text, let entry = model.entry else { return }
        page.draw(
            content: text,
            head: PageHead(
                title: entry.name, byline: entry.byline(source: model.source?.name), highlights: [],
                offset: nil, entry: entry.url, note: model.note, noteUrl: model.unread))
    }
}
