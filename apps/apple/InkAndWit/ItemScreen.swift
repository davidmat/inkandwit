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
    /// Of a PDF: its pages, with where the text is on them.
    private(set) var pdf: (pages: PDFPages, layout: Data)?
    /// Why the pages are not shown, and the text is.
    private(set) var noPages: String?
    /// Where the text was scrolled to, until it stays there.
    @ObservationIgnored private var scrolled: ReaderPage.Spot?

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
        guard item != nil else {
            failure = library.failure ?? Failure(words: "This is not in your library.", status: 404)
            return
        }
        // Counts as a touch. A phone that is full can still read.
        try? library.make(.opened(item: id))
        // Most are read within seconds. One that takes longer is asked for less and less often.
        var pause = 3.0
        while item?.isProcessing == true {
            guard (try? await Task.sleep(for: .seconds(pause))) != nil else { return }
            pause = min(30, pause * 1.5)
            await library.sync()
            read()
        }
        guard item?.status == .ready else { return }
        do {
            let text = try await library.text(id)
            if item?.type == .pdf { await loadPages() }
            content = text
        } catch let error as Failure {
            failure = error
        } catch {}
    }

    private func loadPages() async {
        guard pdf == nil else { return }
        noPages = nil
        do {
            let found = try await library.pdf(id)
            if let pages = PDFPages(found.file) {
                pdf = (pages, found.layout)
            } else {
                noPages = "The pages of this PDF cannot be drawn. This is its text."
            }
        } catch let error as Failure {
            noPages = "The pages could not be loaded, so this is the text. \(error.words)"
        } catch {}
    }

    /// The note on a highlight, also when the highlight got the API's id since it was looked at.
    func note(on highlight: String) -> Note? {
        let id = library.kept.real(highlight)
        return notes.first { $0.targetType == .highlight && $0.targetId == id }
    }

    var shown: [ShownHighlight] {
        highlights.map { ShownHighlight($0, hasNote: note(on: $0.id) != nil) }
    }

    func add(_ selection: Selection) throws -> Highlight {
        let made = Edit.newID()
        return try add(.highlight(id: made, item: id, selection: selection), made)
    }

    func add(_ capture: NewCapture) throws -> Highlight {
        let made = Edit.newID()
        return try add(.capture(id: made, item: id, capture: capture), made)
    }

    private func add(_ edit: Edit, _ made: String) throws -> Highlight {
        try change(edit)
        guard let highlight = highlights.first(where: { $0.id == made }) else {
            throw Failure.phoneFull
        }
        return highlight
    }

    func remove(_ highlight: Highlight) throws {
        try change(.removeHighlight(id: library.kept.real(highlight.id), item: id))
    }

    /// Whether removing it takes something along that Undo could not make again: the picture of a
    /// capture, or a note.
    func isMoreThanWords(_ highlight: Highlight) -> Bool {
        highlight.capture != nil || highlight.position == nil || note(on: highlight.id) != nil
    }

    /// Marks the same words again, after they were removed.
    func putBack(_ highlight: Highlight) throws {
        guard let position = highlight.position else { return }
        _ = try add(
            Selection(
                quote: highlight.quote, prefix: highlight.prefix, suffix: highlight.suffix,
                position: position))
    }

    /// A passage as it is sent to somebody: its words, and where they are from.
    func shared(_ highlight: Highlight) -> String {
        let words = highlight.quote.isEmpty ? highlight.capture?.description ?? "" : "“\(highlight.quote)”"
        let address = item.flatMap { $0.isUpload ? nil : $0.url }
        return [words, [item?.name, address].compactMap { $0 }.joined(separator: "\n")]
            .filter { !$0.isEmpty }.joined(separator: "\n\n")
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

    /// A video and a recording have their place in what plays, not in the text under it.
    func place(_ spot: ReaderPage.Spot) {
        guard item?.isMedia != true else { return }
        scrolled = spot
        if spot.isSettled { settle() }
    }

    /// Keeps the place: once the text stays where it is, and when the reader is left before that.
    func settle() {
        guard let spot = scrolled else { return }
        scrolled = nil
        try? library.make(
            .place(item: id, offset: spot.offset, fraction: spot.fraction, page: spot.page))
        read()
    }

    /// Keeps where the item's own video or recording is. A recording goes on when its page is left,
    /// so what keeps its place must not need the page.
    var keepsPlace: (_ at: Double, _ length: Double) -> Void {
        { [id, library, weak self] at, length in
            let fraction = min(1, max(0, at / length))
            try? library.make(.playing(item: id, at: at, fraction: fraction))
            self?.read()
        }
    }

    /// Where a video or a recording in the text is. A place is kept of what is ten minutes or
    /// longer (decision 1055), and what was played to its end starts over.
    func heard(_ src: String, _ at: Double, of length: Double) {
        guard length >= 600 else { return }
        let place = at >= length - 1 ? 0 : at
        try? library.make(.heard(item: id, src: src, at: place, length: length))
        read()
    }
}

/// The reader. It knows an item by its id, so it opens from a list, a search or a link alike.
struct ItemScreen: View {
    let id: String
    /// The highlight it opens at, when a link was about one.
    var highlight: String?
    /// The list it was opened from, whose items are read one after the other.
    var order: (any ReadingOrder)?
    @Environment(AppModel.self) private var app

    var body: some View {
        Stepping(first: id, order: order) { shown, steps in
            ItemReader(
                id: shown, highlight: shown == id ? highlight : nil, steps: steps,
                library: app.library)
        }
    }
}

private struct ItemReader: View {
    let steps: Steps
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var phase
    /// The title is out of sight, so the bar says it.
    @State private var isTitleAway = false
    /// The member reads on, and the bar at the bottom steps aside.
    @State private var isReadingOn = false
    /// The page of a PDF at the top of the screen.
    @State private var pageAt: Int?
    /// Goes up with each highlight, which the phone answers to the finger.
    @State private var marked = 0
    @State private var model: ItemModel
    @State private var page: ReaderPage
    @State private var opened: Highlight?
    @State private var showsDetails = false
    @State private var showsCollections = false
    /// The page of an item that could not be read, opened here.
    @State private var browsed: Browsed?
    @AppStorage("pdf-pages") private var showsPages = true
    /// What plays: the item itself, or a video of its text.
    @State private var player: Player?
    @State private var isWithoutPlayer = false
    /// The picture that was pressed.
    @State private var picture: PressedPicture?
    /// What was captured of it, kept once the picture is out of the way.
    @State private var captured: (capture: NewCapture, withNote: Bool)?
    @State private var isCapturing = false
    /// The highlight a link led to, until it was opened.
    @State private var led: String?

    private struct Browsed: Identifiable {
        var item: Item
        var address: URL
        var id: String { item.id }
    }

    init(id: String, highlight: String?, steps: Steps, library: Library) {
        self.steps = steps
        _led = State(wrappedValue: highlight)
        _model = State(wrappedValue: ItemModel(id: id, library: library))
        let page = ReaderPage.make(api: library.api, keeper: .init(library.files.pictures, of: id))
        page.opensAt = highlight
        _page = State(wrappedValue: page)
    }

    // In three parts: in one, the compiler gives up on a mistake instead of naming it.
    var body: some View {
        overlaid
            .task {
                listen()
                await model.load()
            }
            .task(id: model.item?.status == .ready) { await openPlayer() }
            .onChange(of: app.changes) { model.read() }
            .onChange(of: model.content) { draw() }
            .onChange(of: showsPages) { draw() }
            .onChange(of: model.shown) { page.show(model.shown) }
            .onChange(of: steps.after, initial: true) { page.foot(steps.after?.name) }
            .sensoryFeedback(.selection, trigger: marked)
            // The phone may be locked before the text has said that it stays where it is.
            .onChange(of: phase) { if phase == .background { model.settle() } }
            .onDisappear {
                page.quiet()
                leavePlayer()
                model.settle()
                // The list behind shows how far the member came.
                app.library.wasRead()
            }
    }

    private var screen: some View {
        VStack(spacing: 0) {
            if let player { panel(player) }
            text.frame(maxWidth: .infinity, maxHeight: .infinity)
                .steps(steps, pull: page.pull)
        }
        .onPaper()
        .navigationTitle(isTitleAway ? model.item?.name ?? "" : "")
        .navigationSubtitle(isTitleAway ? pageWords ?? timeLeft ?? "" : "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { bars }
        .toolbarVisibility(.hidden, for: .tabBar)
        .toolbarVisibility(isReadingOn && !isCapturing ? .hidden : .automatic, for: .bottomBar)
    }

    /// Reference is looked up and not read through, and what plays says itself how far it is.
    private var showsPlace: Bool {
        guard let item = model.item, model.content != nil else { return false }
        return item.shelf != .reference && !item.isMedia
    }

    private var timeLeft: String? { showsPlace ? page.along.left : nil }

    /// Where the member is in a PDF, whose pages have numbers.
    private var pageWords: String? {
        guard showsPages, let pdf = model.pdf, let pageAt else { return nil }
        return "Page \(pageAt + 1) of \(pdf.pages.count)"
    }

    private var overlaid: some View {
        screen
            .sheet(item: $opened) { highlight in
                HighlightSheet(model: model, highlight: highlight, play: playing(highlight))
            }
            .sheet(isPresented: $showsDetails) {
                DetailsSheet(model: model) { highlight in
                    showsDetails = false
                    if let play = playing(highlight) { play() } else { page.reveal(highlight.id) }
                }
            }
            .sheet(isPresented: $showsCollections) { CollectionsSheet(item: model.id, library: app.library) }
            .fullScreenCover(item: $browsed) { browsed in
                BrowserSheet(item: browsed.item, address: browsed.address) { Task { await again() } }
            }
            .fullScreenCover(item: $picture) {
                guard let (capture, withNote) = captured else { return }
                captured = nil
                keep(capture, withNote: withNote)
            } content: { pressed in
                PictureScreen(picture: pressed, page: page) { withNote in
                    captured = (
                        NewCapture(kind: .image, source: pressed.src, alt: pressed.alt), withNote
                    )
                    picture = nil
                }
            }
    }

    @ViewBuilder private var text: some View {
        if model.content != nil {
            ReaderText(page: page)
                .ignoresSafeArea(edges: player == nil ? .all : [.horizontal, .bottom])
                .safeAreaInset(edge: .bottom) {
                    if isCapturing { capturing } else { original }
                }
                .overlay(alignment: .top) {
                    if showsPlace { AlongLine(along: page.along) }
                }
        } else if let failure = model.failure {
            FailureView(failure: failure) { await model.load() }
        } else if let item = model.item, item.status == .failed {
            let address = item.isUpload ? nil : URL(string: item.url)
            ContentUnavailableView {
                Label("Not read", systemImage: "exclamationmark.triangle")
            } description: {
                Group {
                    Text(item.whyFailed)
                    if let address, Browser.isPage(address) {
                        Text("It may ask for a sign-in or a check. Open it here, and keep it once you see it.")
                    }
                }
                .foregroundStyle(Ink.inkMuted)
            } actions: {
                if let address, Browser.isPage(address) {
                    Button("Open the page") { browsed = Browsed(item: item, address: address) }
                        .buttonStyle(FilledButton())
                    Button("Try again") { retry(item) }.buttonStyle(QuietButton())
                }
            }
            .scrolledIfLong()
        } else {
            ProgressView(waiting)
        }
    }

    /// Reads the item again, whose text may be there now.
    private func again() async {
        await app.library.sync()
        await model.load()
    }

    /// Saved again, a link that could not be read is read once more (decision 752).
    private func retry(_ item: Item) {
        Task {
            do {
                _ = try await app.api.save(item.url)
                await again()
            } catch { app.say(error) }
        }
    }

    private var waiting: String {
        if model.item?.isProcessing == true { return "Still being read…" }
        return model.item?.type == .pdf ? "Loading the pages…" : "Loading…"
    }

    /// What cannot be played or drawn here opens where it came from.
    @ViewBuilder private var original: some View {
        if let item = model.item, let url = URL(string: item.url), !item.isUpload,
            let words = words(for: item)
        {
            Button {
                openURL(url)
            } label: {
                Text(words).onFill()
            }
            .prominentGlass()
            .controlSize(.large)
            .padding(.bottom, 8)
        }
    }

    private func words(for item: Item) -> String? {
        switch item.type {
        case .video where isWithoutPlayer: "Watch on \(item.place)"
        case .audio where isWithoutPlayer: "Listen on \(item.place)"
        case .pdf where model.noPages != nil: "Open the PDF"
        default: nil
        }
    }

    @ToolbarContentBuilder private var bars: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            if model.pdf != nil, showsPages {
                Button("Capture a region", systemImage: "crop") { capture(region: !isCapturing) }
                    .barSign()
            } else if model.content != nil {
                LookButton(page: page)
            }
            Button("Details", systemImage: "info") { showsDetails = true }
                .barSign()
                .disabled(model.item == nil)
            Menu("More", systemImage: "ellipsis") {
                StepButtons(steps: steps)
                if model.content != nil, model.pdf == nil || !showsPages { FindButton(page: page) }
                if model.pdf != nil {
                    Picker("Show", selection: $showsPages) {
                        Text("The pages").tag(true)
                        Text("The text alone").tag(false)
                    }
                    .pickerStyle(.inline)
                }
                if let item = model.item {
                    if let url = URL(string: item.url), !item.isUpload {
                        ShareLink(item: url)
                        Button("Open the original", systemImage: "safari") {
                            openURL(url, prefersInApp: true)
                        }
                    }
                    Button("Collections…", systemImage: "square.stack") { showsCollections = true }
                    Button("Delete", systemImage: "trash", role: .destructive) {
                        if app.delete(item) { dismiss() }
                    }
                }
            }
            .barSign()
        }
        // The primary move says what it does, under the thumb; the others are the shelves' own signs.
        if let item = model.item, let first = item.shelf.moves.first {
            ToolbarItemGroup(placement: .bottomBar) {
                ForEach(item.shelf.moves.dropFirst()) { move in
                    Button(move.words, systemImage: move.symbol) { go(item, move) }.barSign()
                }
            }
            ToolbarSpacer(.flexible, placement: .bottomBar)
            ToolbarItem(placement: .bottomBar) {
                Button {
                    go(item, first)
                } label: {
                    Text(first.words).onFill()
                }
                .prominentGlass()
            }
        }
    }

    /// Read and Archive end the reading; any other move leaves the text open.
    private func go(_ item: Item, _ move: Move) {
        guard app.move(item, to: move.shelf) != nil else { return }
        model.read()
        guard move == .done || move == .archive else { return }
        // Who is done with a recording does not go on listening to it.
        player?.stop()
        player = nil
        dismiss()
    }

    private func listen() {
        page.view.uiDelegate = page
        page.onPlace = { [weak model] in
            model?.place($0)
            if pageAt != $0.page { pageAt = $0.page }
        }
        page.onReadingOn = { isOn in withAnimation(.snappy) { isReadingOn = isOn } }
        page.onSave = { [app] url in Task { await app.saveLink(url) } }
        page.onHighlight = { id in opened = model.highlights.first { $0.id == id } }
        page.onStep = steps.go
        page.onTitle = { isTitleAway = $0 }
        page.onLink = { openURL($0, prefersInApp: true) }
        page.on.time = { player?.play(from: $0) }
        page.on.playing = {
            player?.pause()
            app.endListening(another: true)
        }
        page.on.video = { play($0, $1, from: $2) }
        page.on.heard = { [weak model] in model?.heard($0, $1, of: $2) }
        page.on.moment = { keep(NewCapture(kind: .videoMoment, at: $1, src: $0)) }
        page.on.image = { picture = PressedPicture(src: $0, alt: $1) }
        page.on.region = { rect, image in
            isCapturing = false
            guard let image else {
                app.notice = Notice(words: "That page is not drawn yet. Try again in a moment.", kind: .failed)
                return
            }
            keep(
                NewCapture(
                    kind: .pdfRegion, rect: rect,
                    image: .init(mediaType: "image/png", data: image.base64EncodedString())))
        }
        page.view.onHighlight = { withNote in
            Task {
                guard let selection = await page.selected() else { return }
                do {
                    let made = try model.add(selection)
                    marked += 1
                    if withNote { opened = made }
                } catch {
                    app.say(error)
                }
            }
        }
    }

    private func draw() {
        guard let content = model.content, let item = model.item else { return }
        capture(region: false)
        page.draw(
            content: content,
            head: PageHead(
                title: item.title, byline: item.byline, highlights: model.shown,
                // One that was read to its end is opened to be read again.
                offset: item.readingFraction >= 0.97 ? nil : item.readingOffset,
                item: .init(
                    type: item.type, url: item.url, language: item.language, places: item.mediaPlaces),
                note: model.noPages),
            pdf: showsPages ? model.pdf : nil)
        // A link to a moment of a video in the text plays it. One of the item itself waits for
        // the item's player.
        guard let highlight = model.highlights.first(where: { $0.id == led }),
            !item.isMedia || highlight.capture?.source != nil
        else { return }
        led = nil
        if highlight.kind == .videoMoment, highlight.capture?.source != nil {
            playing(highlight)?()
        }
    }

    // MARK: What plays

    private func panel(_ player: Player) -> some View {
        let isVideo = player.src != nil || model.item?.type == .video && !player.isRecording
        return PlayerPanel(
            player: player,
            capture: isVideo ? { captureMoment(of: player) } : nil,
            close: player.src == nil ? nil : { close(player) }
        )
        .modifier(Following(player: player, page: page))
    }

    /// The item's own player, once it is known what it plays.
    private func openPlayer() async {
        guard let item = model.item, item.status == .ready, item.isMedia, player == nil else {
            return
        }
        let linked = model.highlights.first { $0.id == led }?.capture?.at
        // It went on while its page was away.
        if let player = app.takeBack(item.id) {
            player.onStart = starts
            self.player = player
            if let linked { player.play(from: linked) }
            led = nil
            return
        }
        let found = try? await app.library.api.media(item.id)
        guard !Task.isCancelled, player == nil else { return }
        guard let what = found?.player.flatMap({ Player.What($0) }) else {
            isWithoutPlayer = true
            return
        }
        led = nil
        player = Player(
            what, own: what.address.flatMap { app.library.api.ownFile($0, of: item.id) },
            title: item.name, artist: item.author ?? item.place, from: linked ?? item.resumesAt,
            onPlace: model.keepsPlace, onStart: starts)
    }

    /// One thing plays at a time: what begins here stops the text's players and what was listened to.
    private var starts: () -> Void {
        { [weak page, app] in
            page?.pause()
            app.endListening(another: true)
        }
    }

    /// A recording that plays goes on; anything else ends with its page.
    private func leavePlayer() {
        defer { player = nil }
        guard let player else { return }
        if Listening.isOffered, player.src == nil, player.isRecording, player.isPlaying,
            let item = app.library.kept.item(model.id)
        {
            player.onStart = {}
            app.listen(to: player, of: item)
        } else {
            player.stop(another: app.listening != nil)
        }
    }

    /// Plays a video of YouTube in the text, above it.
    private func play(_ src: String, _ id: String, from second: Double) {
        if let player, player.src == src {
            player.play(from: second)
            return
        }
        player?.stop()
        player = Player(
            .youtube(id), src: src, title: model.item?.name ?? "", artist: "", from: second,
            starts: true,
            onPlace: { [weak model] in model?.heard(src, $0, of: $1) }, onStart: starts)
    }

    private func close(_ player: Player) {
        player.stop()
        self.player = nil
        Task { await openPlayer() }
    }

    /// Plays what a highlight was said or seen in; nil for one that has no time.
    private func playing(_ highlight: Highlight) -> (() -> Void)? {
        guard let second = highlight.capture?.at ?? highlight.time?.start else { return nil }
        let src = highlight.kind == .videoMoment ? highlight.capture?.source : nil
        return {
            opened = nil
            Task {
                if await page.play(highlight.id, from: second, in: src) { return }
                if src == nil {
                    if let player { player.play(from: second) } else { page.reveal(highlight.id) }
                } else {
                    app.notice = Notice(words: "That video is no longer in the text.", kind: .failed)
                }
            }
        }
    }

    // MARK: Captures

    private var capturing: some View {
        HStack {
            Text("Drag over the part of a page to keep.").font(.label)
            Spacer()
            Button("Cancel") { capture(region: false) }.buttonStyle(QuietButton())
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 4)
        .floating()
        .padding(Theme.margin)
    }

    private func capture(region isOn: Bool) {
        guard isOn != isCapturing else { return }
        isCapturing = isOn
        page.captures(region: isOn)
    }

    private func captureMoment(of player: Player) {
        let second = player.at
        Task {
            let image = await player.frame()
            keep(NewCapture(kind: .videoMoment, at: second, src: player.src, image: image))
        }
    }

    private func keep(_ capture: NewCapture, withNote: Bool = false) {
        do {
            let made = try model.add(capture)
            if withNote {
                opened = made
            } else {
                app.notice = Notice(words: "Captured. It is in Details.") { [model] in
                    try model.remove(made)
                }
            }
        } catch {
            app.say(error)
        }
    }
}

/// Marks in the transcript what the item's own player says. A view of its own, since the second it
/// is at changes all the time, and the reader around it need not be drawn again for that.
private struct Following: ViewModifier {
    let player: Player
    let page: ReaderPage

    private var second: Int? {
        guard player.src == nil, player.isPlaying || player.at > 0 else { return nil }
        return Int(player.at)
    }

    func body(content: Content) -> some View {
        content.onChange(of: second) { page.said(at: second.map(Double.init)) }
    }
}

extension Item {
    var isMedia: Bool { type == .video || type == .audio }

    /// Where its player starts: where it was left, or at the start when it was played to its end.
    var resumesAt: Double { readingFraction >= 0.97 ? 0 : mediaPosition ?? 0 }
}

extension Highlight {
    /// What it is, over its picture or its words.
    var title: String {
        switch kind {
        case .image: "Picture"
        case .pdfRegion: "Part of a page"
        case .videoMoment: capture?.at.map { "Moment at \(clock($0))" } ?? "Moment"
        default: "Highlight"
        }
    }

    /// Whether there is a place in the text or on the pages to bring into sight, or one to play.
    var hasPlace: Bool {
        position != nil || rects?.isEmpty == false || capture?.source != nil || capture?.at != nil
    }
}

/// What a capture shows: its picture, and what a model says it shows.
struct CaptureView: View {
    let highlight: Highlight
    @Environment(AppModel.self) private var app
    @State private var picture: UIImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let picture {
                Image(uiImage: picture).resizable().scaledToFit()
                    .frame(maxHeight: 320)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10).strokeBorder(.separator, lineWidth: 0.5)
                    )
                    .accessibilityLabel(highlight.capture?.description ?? highlight.title)
            }
            if let words = highlight.capture?.description {
                Text(words).font(.label)
            } else if highlight.capture?.descriptionStatus == .pending {
                Text("Its description is being written…").font(.meta).foregroundStyle(Ink.inkMuted)
            }
        }
        .task(id: highlight.capture?.mediaType) {
            guard highlight.capture?.mediaType != nil else { return }
            picture = await app.library.picture(of: highlight).flatMap { UIImage(data: $0) }
        }
    }
}

/// A highlight, its note, and the way to remove it.
struct HighlightSheet: View {
    let model: ItemModel
    let highlight: Highlight
    var play: (() -> Void)?

    @Environment(\.dismiss) private var dismiss
    @Environment(AppModel.self) private var app
    @State private var note = ""
    @State private var error: String?
    @State private var asksToRemove = false

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        if highlight.capture != nil { CaptureView(highlight: highlight) }
                        if !highlight.quote.isEmpty { QuoteView(words: highlight.quote, isMarked: true) }
                        if let play, let second = highlight.capture?.at ?? highlight.time?.start {
                            Button("Play from \(clock(second))", systemImage: "play.fill", action: play)
                        }
                        ShareLink(item: model.shared(highlight))
                    }
                    Section(named: "Your note") {
                        TextField("Your note", text: $note, prompt: Text("Nothing yet"), axis: .vertical)
                            .lineLimit(3...10)
                    }
                    if let error { Text(error).foregroundStyle(Ink.danger) }
                }
                .raisedRows()
            }
            .onPaper()
            .navigationTitle(highlight.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", role: .close) { dismiss() }.barSign()
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(
                        highlight.capture == nil ? "Remove highlight" : "Remove capture",
                        systemImage: "trash", role: .destructive
                    ) {
                        if model.isMoreThanWords(highlight) { asksToRemove = true } else { remove() }
                    }
                    .barSign()
                    .removalQuestion(highlight, isAsked: $asksToRemove, remove: remove)
                }
                ToolbarItem(placement: .confirmationAction) {
                    SaveButton { act { try model.write(note, on: highlight) } }
                        .disabled(note == saved)
                }
            }
        }
        .partSheet()
        // Words typed and not saved are not lost to a swipe.
        .interactiveDismissDisabled(note != saved)
        .onAppear { note = saved }
    }

    private var saved: String { model.note(on: highlight.id)?.body ?? "" }

    private func remove() { act { try model.remove(highlight, saying: app) } }

    private func act(_ change: () throws -> Void) {
        do {
            try change()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

extension ItemModel {
    /// Removes it and says so, with Undo where its words can be marked again.
    func remove(_ highlight: Highlight, saying app: AppModel) throws {
        let comesBack = !isMoreThanWords(highlight)
        try remove(highlight)
        var notice = Notice(
            words: highlight.capture == nil ? "Highlight removed." : "Capture removed.")
        if comesBack { notice.undo = { try self.putBack(highlight) } }
        app.notice = notice
    }
}

extension View {
    /// Asked only where more goes than Undo brings back.
    fileprivate func removalQuestion(
        _ highlight: Highlight, isAsked: Binding<Bool>, remove: @escaping () -> Void
    ) -> some View {
        confirmationDialog(
            highlight.capture == nil
                ? "Your note goes with the highlight." : "The capture and its note are deleted.",
            isPresented: isAsked, titleVisibility: .visible
        ) {
            Button(
                highlight.capture == nil ? "Remove highlight and note" : "Delete the capture",
                role: .destructive, action: remove)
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
    /// The highlight whose note is written, over the details.
    @State private var opened: Highlight?
    @State private var removing: Highlight?

    var body: some View {
        NavigationStack {
            List {
                Group {
                    if let summary = enrichment?.summary {
                        Section(named: "Summary") { Text(summary).font(.prose) }
                    }
                    if let points = enrichment?.keyPoints, !points.isEmpty {
                        Section(named: "Key points") {
                            ForEach(points, id: \.self) { Text($0).font(.prose) }
                        }
                    }
                    if let why = enrichment?.whyItMatters {
                        Section(named: "Why it matters to you") { Text(why).font(.prose) }
                    }
                    if let topics = enrichment?.topics, !topics.isEmpty {
                        Section(named: "Topics") {
                            Text(topics.map(\.name).joined(separator: " · "))
                        }
                    }
                    Section(named: "Highlights and notes") { marks }
                    if let item = model.item { Section(named: "About") { About(item: item) } }
                }
                .foregroundStyle(Ink.inkReading)
                .raisedRows()
            }
            .onPaper()
            .navigationTitle("Details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", role: .close) { dismiss() }.barSign()
                }
            }
        }
        .partSheet()
        .sheet(item: $opened) { HighlightSheet(model: model, highlight: $0) }
        // What was removed here is undone here: the app's own notice is behind this sheet.
        .overlay(alignment: .bottom) { NoticeBar().padding(.bottom, 16) }
        .onAppear { app.isCovered = true }
        .onDisappear { app.isCovered = false }
        .task {
            enrichment = await app.library.enrichment(model.id)
        }
        .task {
            // A capture is described in the background: looked for again for a minute.
            for _ in 0..<12 {
                guard model.highlights.contains(where: { $0.capture?.descriptionStatus == .pending }),
                    (try? await Task.sleep(for: .seconds(5))) != nil
                else { return }
                await app.library.sync()
            }
        }
    }

    @ViewBuilder private var marks: some View {
        if model.highlights.isEmpty {
            Text("Select words in the text to highlight them.").foregroundStyle(Ink.inkMuted)
        }
        ForEach(model.highlights) { highlight in
            Button {
                reveal(highlight)
            } label: {
                VStack(alignment: .leading, spacing: 8) {
                    if highlight.capture != nil {
                        Text(highlight.title).font(.meta).foregroundStyle(Ink.inkMuted)
                        CaptureView(highlight: highlight)
                    }
                    if !highlight.quote.isEmpty { Text(highlight.quote).font(.quote) }
                    if let note = model.note(on: highlight.id) {
                        Text(note.body).font(.label).foregroundStyle(Ink.ink)
                    }
                }
                .multilineTextAlignment(.leading)
                .padding(.leading, 14)
                .overlay(alignment: .leading) { Ink.pink.color.frame(width: 4) }
            }
            .disabled(!highlight.hasPlace)
            .swipeActions { removal(of: highlight) }
            .contextMenu {
                Button(
                    model.note(on: highlight.id) == nil ? "Add note" : "Edit note",
                    systemImage: "square.and.pencil"
                ) { opened = highlight }
                if !highlight.quote.isEmpty {
                    Button("Copy", systemImage: "doc.on.doc") {
                        UIPasteboard.general.string = highlight.quote
                    }
                }
                ShareLink(item: model.shared(highlight))
                removal(of: highlight)
            }
            .removalQuestion(
                highlight,
                isAsked: Binding(
                    get: { removing?.id == highlight.id }, set: { if !$0 { removing = nil } })
            ) { remove(highlight) }
        }
    }

    private func removal(of highlight: Highlight) -> some View {
        // Red by its tint: the role would take the row away before the question is answered.
        Button("Remove", systemImage: "trash") {
            if model.isMoreThanWords(highlight) { removing = highlight } else { remove(highlight) }
        }
        .tint(.red)
    }

    private func remove(_ highlight: Highlight) {
        do { try model.remove(highlight, saying: app) } catch { app.say(error) }
    }
}

/// Where an item is from, and when it came.
private struct About: View {
    let item: Item

    var body: some View {
        if let author = item.author { LabeledContent("By", value: author) }
        LabeledContent("From", value: item.place)
        if let day = item.published { LabeledContent("Published", value: day) }
        LabeledContent("Saved", value: age(of: item.createdAt))
        LabeledContent("In", value: item.shelf.place)
    }
}
