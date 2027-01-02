import SwiftUI
import WebKit

/// What the reader's page is given to draw, beside the content (`Drawn` in reader/reader.ts).
struct PageHead: Encodable {
    var title: String?
    var byline: String
    var highlights: [ShownHighlight]
    var offset: Int?
    /// Of an entry of Feeds: its address. What its feed attaches is then shown with it.
    var entry: String?
    /// Of an item: what the reader has to know of it beside its text.
    var item: About?
    /// A line between the head and the text.
    var note: String?
    /// The address of a page that could not be read, offered with that line.
    var noteUrl: String?
    /// Of an Encyclopedia page: what it is about, in a sentence.
    var lede: String?

    struct About: Encodable {
        var type: ItemType
        var url: String
        /// What it is written in, which VoiceOver reads it in.
        var language: String?
        var places: [MediaPlace]
    }
}

/// What of an Encyclopedia page its text is drawn from.
struct PageBody: Encodable {
    var body: String
    var citations: [PageCitation]
}

/// What the member marked, and where it stands (`Mark` in reader/reader.ts).
nonisolated struct ShownHighlight: Encodable, Equatable {
    var id: String
    var position: Position?
    var rects: [PageRect]?
    /// Of a capture: the address of its picture.
    var source: String?
    var hasNote: Bool

    init(_ highlight: Highlight, hasNote: Bool) {
        id = highlight.id
        position = highlight.position
        rects = highlight.rects
        source = highlight.kind == .image ? highlight.capture?.source : nil
        self.hasNote = hasNote
    }
}

/// What is done in the text that Swift answers to.
struct ReaderAsk {
    /// A line of the item's own transcript was pressed.
    var time: (_ second: Double) -> Void = { _ in }
    /// A video of YouTube in the text is to be played: its address there, and its id.
    var video: (_ src: String, _ id: String, _ from: Double) -> Void = { _, _, _ in }
    /// Something in the text began to play.
    var playing: () -> Void = {}
    /// Where a long video or recording of the text is.
    var heard: (_ src: String, _ at: Double, _ length: Double) -> Void = { _, _, _ in }
    var moment: (_ src: String, _ at: Double) -> Void = { _, _ in }
    var image: (_ src: String, _ alt: String) -> Void = { _, _ in }
    /// A region of a page, as PNG; nothing when the page was not drawn yet.
    var region: (PageRect, Data?) -> Void = { _, _ in }
}

/// The web view an item's text is drawn in, with `packages/reader`, and the calls between them.
/// Everything the page loads comes through this class: its own files from the app, and the pictures
/// kept with an item from the API with the member's session. The page never sees the session.
final class ReaderPage: NSObject {
    static let scheme = "ink-reader"
    private static let home = URL(string: "\(scheme)://app/index.html")!

    struct Spot {
        var offset: Int
        var fraction: Double
        /// Of a PDF whose pages are drawn.
        var page: Int?
        /// The text stays where it is.
        var isSettled: Bool
    }

    var onPlace: (Spot) -> Void = { _ in }
    var onHighlight: (String) -> Void = { _ in }
    /// The title went out of sight, or came back.
    var onTitle: (_ isAway: Bool) -> Void = { _ in }
    var onLink: (URL) -> Void = { _ in }
    /// The number of a source was pressed: `highlight:<id>` and the like.
    var onCite: (String) -> Void = { _ in }
    /// A link led to another place in the text; whether there is a way back to offer.
    var onMoved: (_ canGoBack: Bool) -> Void = { _ in }
    /// The text was pulled past its end, or down at its top, and let go.
    var onStep: (Way) -> Void = { _ in }
    /// The member reads on, down the text, or turned back to what is around it.
    var onReadingOn: (Bool) -> Void = { _ in }
    /// A link of the text is to be saved.
    var onSave: (URL) -> Void = { _ in }
    /// Whether what was handed over is on the page.
    let paint = Paint()
    let pull = Pull()
    var on = ReaderAsk()

    /// Made when it is first shown: SwiftUI makes a reader's page anew each time the screen under it
    /// is drawn, and keeps only the first.
    private(set) lazy var view = makeView()
    private let api: API
    /// Where the pictures of this text are kept; nothing for a page of the Encyclopedia.
    private let keeper: Keeper?
    /// How far an item's text is read.
    let along = Along()
    private var surface: Surface?
    private var isReady: Bool { surface?.isReady ?? false }
    /// What is drawn, kept to draw it again when iOS took the page's process away.
    private var drawn: (content: String, head: PageHead, layout: String?)?
    /// The PDF whose pages are shown.
    private var pages: PDFPages?
    /// The name of the text that comes after this one.
    private var next: String?
    /// A text waits for the view to be on the screen.
    private var isOwed = false
    private var isReadingOn = false
    /// Waits for the text to be painted, and tells when it was not.
    private var watch: Task<Void, Never>?
    /// The next drag marks a region of a page.
    private var isMarking = false
    /// Whose way back by a swipe is off, while a region is marked.
    private weak var navigation: UINavigationController?
    /// The highlight a link led to, brought into sight once the text is drawn.
    var opensAt: String?

    struct Keeper {
        var pictures: Pictures
        /// The item or the entry they are of.
        var owner: String
        fileprivate let turn: Int

        init(_ pictures: Pictures, of owner: String) {
            self.pictures = pictures
            self.owner = owner
            turn = pictures.turn
        }
    }

    static func make(api: API, keeper: Keeper? = nil) -> ReaderPage {
        ReaderPage(api: api, keeper: keeper)
    }

    private init(api: API, keeper: Keeper?) {
        self.api = api
        self.keeper = keeper
    }

    // MARK: The web view, ready before it is asked for

    /// A web view with the reader's page loaded and no text in it, for the next text that is opened:
    /// starting one takes longer than drawing most texts.
    private static var ready: Surface?

    static func prepare() {
        if ready == nil { ready = Surface() }
    }

    /// A page at rest holds memory that iOS counts as the app's.
    static func letGoOfReady() { ready = nil }

    private func makeView() -> SelectableWebView {
        let surface = Self.ready ?? Surface()
        Self.ready = nil
        self.surface = surface
        surface.page = self
        let view = surface.view
        view.isOpaque = false
        view.backgroundColor = Ink.paper.ui
        view.scrollView.backgroundColor = Ink.paper.ui
        view.accessibilityIdentifier = "reader"
        // A text shorter than the screen is pulled too.
        view.scrollView.alwaysBounceVertical = true
        // The text ends where the bar begins, without a fade (`paperBehindBar`).
        view.scrollView.topEdgeEffect.style = .hard
        view.isFindInteractionEnabled = true
        view.scrollView.panGestureRecognizer.addTarget(self, action: #selector(dragged))
        let twice = UITapGestureRecognizer(target: self, action: #selector(pressedTwice))
        twice.numberOfTapsRequired = 2
        twice.cancelsTouchesInView = false
        twice.delegate = self
        view.addGestureRecognizer(twice)
        #if DEBUG
            view.isInspectable = true
        #endif
        view.onShown = { [weak self] in
            if self?.isOwed == true { self?.drawNow() }
        }
        // One that was ready said so before it had a page to say it to.
        if surface.isReady { begin() }
        // Once this text is open, the next web view is made ready.
        Task {
            try? await Task.sleep(for: .seconds(1))
            if UIApplication.shared.applicationState == .active { Self.prepare() }
        }
        return view
    }

    /// The page is loaded, and takes a text.
    private func begin() {
        dress()
        drawNow()
        foot(next)
    }

    /// Lets go of the screen it was on, which holds it: a reader that was left goes away.
    func quiet() {
        swipesBack(true)
        view.findInteraction?.dismissFindNavigator()
        onHighlight = { _ in }
        onTitle = { _ in }
        onLink = { _ in }
        onCite = { _ in }
        // The way back in a text goes with the text.
        onMoved(false)
        onMoved = { _ in }
        onStep = { _ in }
        onReadingOn = { _ in }
        onSave = { _ in }
        on = ReaderAsk()
        view.onHighlight = { _ in }
        view.onComment = {}
    }

    @objc private func dragged(_ pan: UIPanGestureRecognizer) {
        switch pan.state {
        case .changed:
            pull.moved(view.scrollView)
            // A finger that only rests on the text says nothing.
            let speed = pan.velocity(in: view).y
            // Nor does one past the end: a bar that leaves then changes the room the pull is made in.
            if abs(speed) > 200, pull.way == nil {
                reads(on: speed < 0 && view.scrollView.contentOffset.y > 0)
            }
        case .ended:
            var way = pull.isReady ? pull.way : nil
            // A flick back to the top ends there: only a finger that slowed down asks for the text
            // before.
            if way == .before, pan.velocity(in: view).y > 500 { way = nil }
            pull.letGo()
            if let way { onStep(way) }
        case .cancelled, .failed: pull.letGo()
        default: break
        }
    }

    private func reads(on isOn: Bool) {
        // VoiceOver goes through a page by its elements, and needs them where they are.
        let isOn = isOn && !UIAccessibility.isVoiceOverRunning
        guard isOn != isReadingOn else { return }
        isReadingOn = isOn
        onReadingOn(isOn)
    }

    // MARK: Swift to the page

    /// With a PDF its pages are drawn, and `layout` says where the text is on them.
    func draw(content: Data, head: PageHead, pdf: (pages: PDFPages, layout: Data)? = nil) {
        pages = pdf?.pages
        drawn = (
            String(decoding: content, as: UTF8.self), head,
            pdf.map { String(decoding: $0.layout, as: UTF8.self) }
        )
        drawNow()
        watchPaint(of: head.entry == nil ? .item : .entry)
    }

    func draw(_ page: PageBody, head: PageHead) {
        drawn = ("{\"written\":\(json(page))}", head, nil)
        drawNow()
        watchPaint(of: .page)
    }

    /// Tells of a text that the member looked at for ten seconds and that was never painted
    /// (decision 1390). Only the seconds it was on the screen of the open app count.
    private func watchPaint(of text: Fault.Text) {
        watch?.cancel()
        guard !paint.isThere else { return }
        watch = Task { [weak self] in
            var seen = 0
            for _ in 0..<60 {
                guard (try? await Task.sleep(for: .seconds(1))) != nil, let self,
                    !paint.isThere
                else { return }
                if surface?.view.isShown == true, UIApplication.shared.applicationState == .active {
                    seen += 1
                }
                if seen == 10 { return Faults.shared.note(.text(text)) }
            }
        }
    }

    /// Drawn only where it is seen: WebKit paints nothing for a view that is in no window or has no
    /// size, and now and then did not make up for it once the view was shown.
    private func drawNow() {
        guard isReady, let drawn else { return }
        isOwed = surface?.view.isShown != true
        guard !isOwed else { return }
        // Another text is read at its usual size.
        if let scroll = surface?.view.scrollView, scroll.zoomScale > scroll.minimumZoomScale {
            scroll.zoomScale = scroll.minimumZoomScale
        }
        call(
            """
            inkAndWit.open(content, head, layout);
            if (at) inkAndWit.reveal(at);
            """,
            [
                "head": json(drawn.head), "content": drawn.content, "at": opensAt ?? "",
                "layout": drawn.layout ?? "null",
            ])
        opensAt = nil
    }

    func show(_ highlights: [ShownHighlight]) {
        guard drawn != nil else { return }
        drawn?.head.highlights = highlights
        guard isReady else { return }
        call("inkAndWit.show(JSON.parse(highlights))", ["highlights": json(highlights)])
    }

    /// Names the text that comes next, at the end of this one.
    func foot(_ name: String?) {
        next = name
        guard isReady else { return }
        call("inkAndWit.foot(name || null)", ["name": name ?? ""])
    }

    /// Marks the line of the transcript that is said at this second; nil before anything is played.
    func said(at second: Double?) {
        guard isReady else { return }
        call("inkAndWit.said(at < 0 ? null : at)", ["at": second ?? -1])
    }

    func note(_ words: String?, page: String?) {
        guard drawn != nil else { return }
        drawn?.head.note = words
        drawn?.head.noteUrl = page
        guard isReady else { return }
        call("inkAndWit.note(words, page || null)", ["words": words ?? "", "page": page ?? ""])
    }

    /// Sets the text as the member chose to read.
    func dress() {
        guard isReady else { return }
        let look = ReadingLook.kept
        call(
            "inkAndWit.look(step, face, lines)",
            ["step": look.scale, "face": look.face.rawValue, "lines": look.lines.share])
    }

    func reveal(_ highlight: String) { call("inkAndWit.reveal(id)", ["id": highlight]) }

    /// Finds words in the text, with the system's own bar for it.
    func find() { view.findInteraction?.presentFindNavigator(showingReplace: false) }

    /// Pauses what plays in the text.
    func pause() { call("inkAndWit.pause()", [:]) }

    /// Back to the link inside the text that was followed last.
    func goBack() { call("inkAndWit.goBack()", [:]) }

    /// Plays what a highlight was said or seen in, when that is in the text.
    func play(_ highlight: String, from second: Double, in src: String?) async -> Bool {
        let answer = try? await view.callAsyncJavaScript(
            "return inkAndWit.play(id, at, src || null)",
            arguments: ["id": highlight, "at": second, "src": src ?? ""], contentWorld: .page)
        return answer as? Bool ?? false
    }

    /// The next drag over a page captures that region of it.
    func captures(region isOn: Bool) {
        isMarking = isOn
        swipesBack(!isOn)
        call("inkAndWit.region(on)", ["on": isOn])
    }

    /// On a page of a PDF, pressing twice fits the column under the finger to the screen, and pressing
    /// twice again shows the whole page.
    @objc private func pressedTwice(_ press: UITapGestureRecognizer) {
        guard pages != nil, !isMarking else { return }
        let scroll = view.scrollView
        let usual = scroll.minimumZoomScale
        guard scroll.zoomScale < usual * 1.05 else {
            scroll.setZoomScale(usual, animated: true)
            return
        }
        // In the page's own points, which are the scroll view's while nothing is enlarged.
        let spot = press.location(in: scroll)
        Task {
            let found = try? await view.callAsyncJavaScript(
                "return inkAndWit.blockAt(x, y)", arguments: ["x": spot.x, "y": spot.y],
                contentWorld: .page)
            guard pages != nil, !isMarking, scroll.zoomScale < usual * 1.05 else { return }
            let block = (found as? [String: Any]).flatMap { found -> (x: Double, w: Double)? in
                guard let x = found["x"] as? Double, let w = found["w"] as? Double, w > 0 else { return nil }
                return (x, w)
            }
            // Where there is no column, as on a drawing, the spot itself is enlarged.
            let room = (width: Double(scroll.bounds.width), height: Double(scroll.bounds.height))
            let most = Double(scroll.maximumZoomScale / usual)
            let margin = 6.0
            let width = max((block?.w ?? room.width / 2.5) + 2 * margin, room.width / most)
            let height = width * room.height / max(room.width, 1)
            let middle = block.map { $0.x + $0.w / 2 } ?? Double(spot.x)
            scroll.zoom(
                to: CGRect(
                    x: max(0, middle - width / 2), y: max(0, Double(spot.y) - height / 2), width: width,
                    height: height),
                animated: !UIAccessibility.isReduceMotionEnabled)
        }
    }

    /// A drag to the right over the page leaves the screen, but not one that marks a region.
    private func swipesBack(_ isOn: Bool) {
        if !isOn {
            var next: UIResponder? = view
            while let here = next, !(here is UINavigationController) { next = here.next }
            navigation = next as? UINavigationController
        }
        navigation?.interactivePopGestureRecognizer?.isEnabled = isOn
        navigation?.interactiveContentPopGestureRecognizer?.isEnabled = isOn
        if isOn { navigation = nil }
    }

    /// The passage that is selected now, which is then no longer selected.
    func selected() async -> Selection? { await selected(as: Selection.self) }

    /// The same of an Encyclopedia page.
    func passage() async -> Passage? { await selected(as: Passage.self) }

    private func selected<Found: Decodable>(as type: Found.Type) async -> Found? {
        let answer = try? await view.callAsyncJavaScript(
            "return JSON.stringify(inkAndWit.selected())", contentWorld: .page)
        guard let text = answer as? String else { return nil }
        return try? JSONDecoder().decode(type, from: Data(text.utf8))
    }

    private func call(_ script: String, _ arguments: [String: Any]) {
        Task {
            do {
                _ = try await view.callAsyncJavaScript(
                    script, arguments: arguments, contentWorld: .page)
            } catch WKError.javaScriptExceptionOccurred {
                // A mistake of ours that leaves the page empty: the tests stop on it.
                assertionFailure("The reader's page failed on: \(script)")
            } catch {}
        }
    }

    private func json(_ value: some Encodable) -> String {
        (try? JSONEncoder().encode(value)).map { String(decoding: $0, as: UTF8.self) } ?? "null"
    }

    // MARK: The page to Swift

    fileprivate func said(_ body: Any) {
        guard let said = body as? [String: Any] else { return }
        switch said["type"] as? String {
        case "ready": begin()
        case "drawn": paint.isThere = true
        case "next": onStep(.after)
        case "copy":
            if let text = said["text"] as? String { UIPasteboard.general.string = text }
        case "place":
            guard let offset = said["offset"] as? Int, let fraction = said["fraction"] as? Double
            else { return }
            drawn?.head.offset = offset
            // At the end there is nothing left to read on to.
            if fraction > 0.995 { reads(on: false) }
            onPlace(
                Spot(
                    offset: offset, fraction: fraction, page: said["page"] as? Int,
                    isSettled: said["settled"] as? Bool ?? false))
        case "along":
            guard let fraction = said["fraction"] as? Double else { return }
            along.is(at: fraction, left: said["left"] as? String)
        case "title":
            if let isAway = said["isAway"] as? Bool { onTitle(isAway) }
        case "highlight":
            if let id = said["id"] as? String { onHighlight(id) }
        case "cite":
            if let source = said["source"] as? String { onCite(source) }
        case "moved":
            if let canGoBack = said["canGoBack"] as? Bool { onMoved(canGoBack) }
        case "link":
            if let text = said["url"] as? String, let url = URL(string: text) { onLink(url) }
        case "time":
            if let second = said["seconds"] as? Double { on.time(second) }
        case "playing": on.playing()
        case "video":
            guard let src = said["src"] as? String, let id = said["id"] as? String else { return }
            on.video(src, id, said["at"] as? Double ?? 0)
        case "heard":
            guard let src = said["src"] as? String, let at = said["at"] as? Double,
                let length = said["duration"] as? Double
            else { return }
            on.heard(src, at, length)
        case "moment":
            guard let src = said["src"] as? String, let at = said["at"] as? Double else { return }
            on.moment(src, at)
        case "image":
            if let src = said["src"] as? String { on.image(src, said["alt"] as? String ?? "") }
        case "region":
            guard let found = said["rect"] as? [String: Any],
                let data = try? JSONSerialization.data(withJSONObject: found),
                let rect = try? JSONDecoder().decode(PageRect.self, from: data)
            else { return }
            on.region(rect, (said["image"] as? String).flatMap { Data(base64Encoded: $0) })
        default: break
        }
    }

    // MARK: What the page loads

    /// A picture of the text, by the address the text has for it, to be shown by itself.
    func picture(at src: String) async -> UIImage? {
        let data =
            src.hasPrefix("data:")
            ? URL(string: src).flatMap { try? Data(contentsOf: $0) } : await picture(src)
        guard let data else { return nil }
        return await UIImage.looked(at: data)
    }

    /// The bytes of a picture, kept with the text it is of, or asked for where it is.
    private func picture(_ src: String) async -> Data? {
        // A picture of a book and one the member captured are at the API's own paths. No other path
        // of the API is asked for.
        if src.hasPrefix("/"), src.wholeMatch(of: Self.ownPicture) == nil { return nil }
        let own: @Sendable (String) async -> Data? = { [api] in try? await api.asset(path: $0) }
        if let keeper {
            return await keeper.pictures.picture(src, of: keeper.owner, turn: keeper.turn, own: own)
        }
        if src.hasPrefix("/") { return await own(src) }
        guard let address = Pictures.address(src) else { return nil }
        return try? await PictureAsk.site(address, isAhead: false)
    }

    private static let ownPicture = /\/items\/[^\/]+\/assets\/[^\/]+|\/highlights\/[^\/]+\/media/

    private func file(at url: URL) async -> (Data, String)? {
        let path = url.path(percentEncoded: true)
        let asked = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let value = { (name: String) in asked.first { $0.name == name }?.value }
        let src = path == "/picture" ? value("src") : path.wholeMatch(of: Self.ownPicture).map { _ in path }
        if let src {
            guard let data = await picture(src), let type = Pictures.kind(of: data) else { return nil }
            return (data, type)
        }
        // A page of the PDF that is open, drawn here.
        if let match = path.wholeMatch(of: /\/pdf\/(\d{1,6})/) {
            let number = { (name: String) in value(name).flatMap { Double($0) } }
            guard let pages, let index = Int(match.output.1), let width = number("w"),
                (1...100_000).contains(width)
            else { return nil }
            var part: CGRect?
            if let x = number("x"), let y = number("y"), let w = number("pw"), let h = number("ph") {
                part = CGRect(x: x, y: y, width: w, height: h)
            }
            guard let picture = await pages.picture(of: index, width: Int(width), part: part)
            else { return nil }
            return (picture, "image/jpeg")
        }
        return Self.own(url)
    }

    /// One of the page's own files, which are in the app.
    private static func own(_ url: URL) -> (Data, String)? {
        let path = url.path(percentEncoded: true)
        let name = url.lastPathComponent
        guard path == "/\(name)",
            let file = Bundle.main.url(forResource: name, withExtension: nil, subdirectory: "Reader"),
            let data = try? Data(contentsOf: file)
        else { return nil }
        let types = [
            "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8",
            "css": "text/css; charset=utf-8", "woff2": "font/woff2",
        ]
        return types[file.pathExtension].map { (data, $0) }
    }

    /// A web view that has the reader's page, and what WebKit asks and tells of it. It is made before
    /// there is a text for it. WebKit holds what it calls, so the page is held weakly here, and the web
    /// view by the page: a reader that was left goes away.
    private final class Surface {
        let view: SelectableWebView
        private let ear = Ear()

        var isReady: Bool { ear.isReady }
        var page: ReaderPage? {
            get { ear.page }
            set { ear.page = newValue }
        }

        init() {
            // The ear comes first: a web view takes what it asks only when it is made.
            let configuration = WKWebViewConfiguration()
            configuration.allowsInlineMediaPlayback = true
            configuration.websiteDataStore = .nonPersistent()
            configuration.setURLSchemeHandler(ear, forURLScheme: ReaderPage.scheme)
            configuration.userContentController.add(ear, name: "reader")
            // Of the screen's size from the start, so that the page is laid out once.
            view = SelectableWebView(frame: Self.room, configuration: configuration)
            view.navigationDelegate = ear
            view.load(URLRequest(url: ReaderPage.home))
        }

        private static var room: CGRect {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            return scenes.first?.effectiveGeometry.coordinateSpace.bounds
                ?? CGRect(x: 0, y: 0, width: 390, height: 844)
        }
    }

    private final class Ear: NSObject, WKScriptMessageHandler, WKURLSchemeHandler,
        WKNavigationDelegate
    {
        weak var page: ReaderPage?
        private(set) var isReady = false
        private var loading: [ObjectIdentifier: Task<Void, Never>] = [:]

        func userContentController(
            _ controller: WKUserContentController, didReceive message: WKScriptMessage
        ) {
            // Only the app's own page speaks, not a player framed in it.
            guard message.frameInfo.isMainFrame else { return }
            if (message.body as? [String: Any])?["type"] as? String == "ready" { isReady = true }
            page?.said(message.body)
        }

        func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
            let key = ObjectIdentifier(task)
            guard let url = task.request.url else { return }
            loading[key] = Task { [weak self] in
                let found: (Data, String)?
                if let page = self?.page {
                    found = await page.file(at: url)
                } else {
                    found = ReaderPage.own(url)
                }
                // Stopped: WebKit no longer takes an answer for it.
                guard let self, loading.removeValue(forKey: key) != nil else { return }
                guard let (data, type) = found else {
                    task.didFailWithError(URLError(.fileDoesNotExist))
                    return
                }
                let response = HTTPURLResponse(
                    url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Type": type, "Content-Length": String(data.count)])!
                task.didReceive(response)
                task.didReceive(data)
                task.didFinish()
            }
        }

        func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
            loading.removeValue(forKey: ObjectIdentifier(task))?.cancel()
        }

        /// The page stays the reader: a link is told to Swift, and only a player loads in its frame.
        func webView(
            _ webView: WKWebView, decidePolicyFor action: WKNavigationAction
        ) async -> WKNavigationActionPolicy {
            guard let frame = action.targetFrame else { return .cancel }
            if frame.isMainFrame { return action.request.url == ReaderPage.home ? .allow : .cancel }
            return .allow
        }

        /// iOS took the page's process away: it is loaded again, and says when it is ready.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            isReady = false
            page?.paint.isThere = false
            webView.load(URLRequest(url: ReaderPage.home))
        }
    }
}

/// A web view whose menu over a selection begins with the app's own moves.
final class SelectableWebView: WKWebView {
    /// What can be done with a selection here.
    enum Offer { case highlight, comment, nothing }

    var offer = Offer.highlight
    var onHighlight: (_ withNote: Bool) -> Void = { _ in }
    var onComment: () -> Void = {}
    /// The view came into a window with a size.
    var onShown: () -> Void = {}

    var isShown: Bool { window != nil && !bounds.isEmpty }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if isShown { onShown() }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if isShown { onShown() }
    }

    override func buildMenu(with builder: any UIMenuBuilder) {
        super.buildMenu(with: builder)
        if let own { builder.insertSibling(own, beforeMenu: .standardEdit) }
    }

    private var own: UIMenu? {
        switch offer {
        case .nothing: return nil
        case .comment:
            let comment = UIAction(
                title: String(localized: "Comment (action)", defaultValue: "Comment"),
                image: UIImage(systemName: "text.bubble")
            ) {
                [weak self] _ in self?.onComment()
            }
            return UIMenu(options: .displayInline, children: [comment])
        case .highlight: break
        }
        let highlight = UIAction(
            title: String(localized: "Highlight (action)", defaultValue: "Highlight"),
            image: UIImage(systemName: "highlighter")
        ) {
            [weak self] _ in self?.onHighlight(false)
        }
        let note = UIAction(
            title: String(localized: "Add note"), image: UIImage(systemName: "square.and.pencil")
        ) {
            [weak self] _ in self?.onHighlight(true)
        }
        return UIMenu(options: .displayInline, children: [highlight, note])
    }
}

struct ReaderWebView: UIViewRepresentable {
    let page: ReaderPage

    func makeUIView(context: Context) -> SelectableWebView { page.view }
    func updateUIView(_ view: SelectableWebView, context: Context) {}
}

/// Whether a text is on the page: until then the page is as empty as one that has nothing to say.
@Observable
final class Paint {
    fileprivate(set) var isThere = false
}

/// How far an item's text is read, and how long the rest takes as the web app counts it.
@Observable
final class Along {
    private(set) var fraction = 0.0
    /// "12 min left".
    private(set) var left: String?

    fileprivate func `is`(at fraction: Double, left: String?) {
        self.fraction = fraction
        // It changes a few times over a text, and the bar that says it is drawn again only then.
        if self.left != left { self.left = left }
    }
}

/// The place in a text, as a thin line under the reader's bar. VoiceOver hears it from the bar.
struct AlongLine: View {
    let along: Along

    var body: some View {
        Rectangle().fill(Ink.ink)
            .frame(height: 2)
            .scaleEffect(x: along.fraction, anchor: .leading)
            // On the bar's paper with paper under it: a page of a PDF is white at night too, and the
            // line would be its edge.
            .offset(y: -4)
            .accessibilityHidden(true)
            .allowsHitTesting(false)
    }
}

extension ReaderPage: UIGestureRecognizerDelegate {
    /// WebKit has presses of its own for the same finger.
    func gestureRecognizer(
        _ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool { true }
}

/// Pressing and holding a link offers what the app can do with it, and loads nothing of its page.
extension ReaderPage: WKUIDelegate {
    func webView(
        _ webView: WKWebView, contextMenuConfigurationFor element: WKContextMenuElementInfo
    ) async -> UIContextMenuConfiguration? {
        guard let url = element.linkURL, ["http", "https"].contains(url.scheme) else { return nil }
        return UIContextMenuConfiguration(actionProvider: { [weak self] _ in
            UIMenu(children: [
                UIAction(title: String(localized: "Open"), image: UIImage(systemName: "safari")) { _ in
                    self?.onLink(url)
                },
                UIAction(
                    title: String(localized: "Save to your library"), image: UIImage(systemName: "plus")
                ) { _ in self?.onSave(url) },
                UIAction(title: String(localized: "Copy link"), image: UIImage(systemName: "doc.on.doc")) {
                    _ in
                    UIPasteboard.general.url = url
                },
                UIAction(
                    title: String(localized: "Share…"), image: UIImage(systemName: "square.and.arrow.up")
                ) { _ in
                    self?.share(url)
                },
            ])
        })
    }

    func share(_ url: URL) {
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(
            x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        var top = view.window?.rootViewController
        while let over = top?.presentedViewController { top = over }
        top?.present(sheet, animated: true)
    }
}

extension View {
    /// Paper behind the bar and the clock of a page for reading, over the text that scrolls under them:
    /// the system's blur leaves large letters readable there (decision 1425).
    func paperBehindBar() -> some View {
        overlay(alignment: .top) {
            Color.clear.frame(height: 0)
                .background(Ink.paper.color, ignoresSafeAreaEdges: .top)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }
}

/// The text of a reader, and a sign that it is on its way while the page is still empty. A moment is
/// given first, so that a text that is there at once comes without one.
struct ReaderText: View {
    let page: ReaderPage
    @State private var isLate = false

    var body: some View {
        ReaderWebView(page: page)
            .overlay {
                if isLate, !page.paint.isThere { ProgressView("Loading…") }
            }
            .task {
                try? await Task.sleep(for: .milliseconds(400))
                isLate = true
            }
    }
}
