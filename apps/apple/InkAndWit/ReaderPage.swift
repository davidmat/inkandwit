import SwiftUI
import WebKit

enum TextSize: String, CaseIterable, Identifiable {
    case small, medium, large
    var id: Self { self }
    var words: String { rawValue.capitalized }
}

/// What the reader's page is given to draw, beside the content (`Drawn` in reader/reader.ts).
struct PageHead: Encodable {
    var title: String?
    var byline: String
    var highlights: [ShownHighlight]
    var offset: Int?
    var size: String
    /// Of an entry of Periodicals: its address. What its feed attaches is then shown with it.
    var entry: String?
    /// A line between the head and the text.
    var note: String?
    /// Of an Encyclopedia page: what it is about, in a sentence.
    var lede: String?
}

/// What of an Encyclopedia page its text is drawn from.
struct PageBody: Encodable {
    var body: String
    var citations: [PageCitation]
}

nonisolated struct ShownHighlight: Encodable, Equatable {
    var id: String
    var position: Position
    var hasNote: Bool
}

/// The web view an item's text is drawn in, with `packages/reader`, and the calls between them.
/// Everything the page loads comes through this class: its own files from the app, and the pictures
/// kept with an item from the API with the member's session. The page never sees the session.
final class ReaderPage: NSObject {
    static let scheme = "ink-reader"
    private static let home = URL(string: "\(scheme)://app/index.html")!

    var onPlace: (_ offset: Int, _ fraction: Double, _ settled: Bool) -> Void = { _, _, _ in }
    var onHighlight: (String) -> Void = { _ in }
    var onLink: (URL) -> Void = { _ in }
    /// The number of a source was pressed: `highlight:<id>` and the like.
    var onCite: (String) -> Void = { _ in }

    let view: SelectableWebView
    private let api: API
    private var isReady = false
    /// What is drawn, kept to draw it again when iOS took the page's process away.
    private var drawn: (content: String, head: PageHead)?
    /// The highlight a link led to, brought into sight once the text is drawn.
    var opensAt: String?
    private var loading: [ObjectIdentifier: Task<Void, Never>] = [:]

    /// The handler comes first: a web view takes what it asks only when it is made.
    static func make(api: API) -> ReaderPage {
        let handler = Handler()
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(handler, forURLScheme: scheme)
        configuration.userContentController.add(handler, name: "reader")
        let page = ReaderPage(api: api, configuration: configuration)
        handler.page = page
        page.view.navigationDelegate = page
        page.view.load(URLRequest(url: home))
        return page
    }

    private init(api: API, configuration: WKWebViewConfiguration) {
        self.api = api
        view = SelectableWebView(frame: .zero, configuration: configuration)
        super.init()
        view.isOpaque = false
        view.backgroundColor = Ink.paper.ui
        view.scrollView.backgroundColor = Ink.paper.ui
        view.accessibilityIdentifier = "reader"
        #if DEBUG
            view.isInspectable = true
        #endif
    }

    /// Lets go of the screen it was on, which holds it: a reader that was left goes away.
    func quiet() {
        onHighlight = { _ in }
        onLink = { _ in }
        onCite = { _ in }
        view.onHighlight = { _ in }
        view.onComment = {}
    }

    // MARK: Swift to the page

    func draw(content: Data, head: PageHead) {
        drawn = (String(decoding: content, as: UTF8.self), head)
        drawNow()
    }

    func draw(_ page: PageBody, head: PageHead) {
        drawn = ("{\"page\":\(json(page))}", head)
        drawNow()
    }

    private func drawNow() {
        guard isReady, let drawn else { return }
        call(
            """
            const { blocks, enclosures, page } = JSON.parse(content);
            inkAndWit.draw({ ...JSON.parse(head), blocks, enclosures, page });
            if (at) inkAndWit.reveal(at);
            """,
            ["head": json(drawn.head), "content": drawn.content, "at": opensAt ?? ""])
        opensAt = nil
    }

    func show(_ highlights: [ShownHighlight]) {
        guard drawn != nil else { return }
        drawn?.head.highlights = highlights
        guard isReady else { return }
        call("inkAndWit.show(JSON.parse(highlights))", ["highlights": json(highlights)])
    }

    func note(_ words: String?) {
        guard drawn != nil else { return }
        drawn?.head.note = words
        guard isReady else { return }
        call("inkAndWit.note(words)", ["words": words ?? ""])
    }

    func resize(_ size: TextSize) {
        drawn?.head.size = size.rawValue
        guard isReady else { return }
        call("inkAndWit.size(size)", ["size": size.rawValue])
    }

    func reveal(_ highlight: String) { call("inkAndWit.reveal(id)", ["id": highlight]) }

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
            _ = try? await view.callAsyncJavaScript(
                script, arguments: arguments, contentWorld: .page)
        }
    }

    private func json(_ value: some Encodable) -> String {
        (try? JSONEncoder().encode(value)).map { String(decoding: $0, as: UTF8.self) } ?? "null"
    }

    // MARK: The page to Swift

    fileprivate func said(_ body: Any) {
        guard let said = body as? [String: Any] else { return }
        switch said["type"] as? String {
        case "ready":
            isReady = true
            drawNow()
        case "place":
            guard let offset = said["offset"] as? Int, let fraction = said["fraction"] as? Double
            else { return }
            drawn?.head.offset = offset
            onPlace(offset, fraction, said["settled"] as? Bool ?? false)
        case "highlight":
            if let id = said["id"] as? String { onHighlight(id) }
        case "cite":
            if let source = said["source"] as? String { onCite(source) }
        case "link":
            if let text = said["url"] as? String, let url = URL(string: text) { onLink(url) }
        default: break
        }
    }

    // MARK: What the page loads

    fileprivate func start(_ task: any WKURLSchemeTask) {
        let key = ObjectIdentifier(task)
        guard let url = task.request.url else { return }
        loading[key] = Task { [weak self] in
            let found = await self?.file(at: url)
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

    fileprivate func stop(_ task: any WKURLSchemeTask) {
        loading.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }

    private func file(at url: URL) async -> (Data, String)? {
        let path = url.path(percentEncoded: true)
        // A picture of a book and one the member captured are at the API's own paths. No other path
        // of the API is asked for.
        if path.wholeMatch(of: /\/items\/[^\/]+\/assets\/[^\/]+|\/highlights\/[^\/]+\/media/) != nil {
            guard let data = try? await api.asset(path: path), let type = Self.picture(data)
            else { return nil }
            return (data, type)
        }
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

    /// What a picture is, by its first bytes. A drawing (SVG) is told by its text.
    static func picture(_ data: Data) -> String? {
        let start = [UInt8](data.prefix(12))
        if start.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return "image/png" }
        if start.starts(with: [0xFF, 0xD8, 0xFF]) { return "image/jpeg" }
        if start.starts(with: Array("GIF8".utf8)) { return "image/gif" }
        if start.starts(with: Array("RIFF".utf8)), start.dropFirst(8) == ArraySlice("WEBP".utf8) {
            return "image/webp"
        }
        if start.dropFirst(4).starts(with: Array("ftypavif".utf8)) { return "image/avif" }
        let text = String(decoding: data.prefix(1024), as: UTF8.self)
        return text.contains("<svg") ? "image/svg+xml" : nil
    }

    /// Between WebKit, which holds what it calls, and the page, which holds the web view: held
    /// weakly here, so a reader that was left goes away.
    private final class Handler: NSObject, WKScriptMessageHandler, WKURLSchemeHandler {
        weak var page: ReaderPage?

        func userContentController(
            _ controller: WKUserContentController, didReceive message: WKScriptMessage
        ) {
            // Only the app's own page speaks, not a player framed in it.
            guard message.frameInfo.isMainFrame else { return }
            page?.said(message.body)
        }

        func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) { page?.start(task) }
        func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) { page?.stop(task) }
    }
}

extension ReaderPage: WKNavigationDelegate {
    /// The page stays the reader: a link is told to Swift, and only a player loads in its frame.
    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction
    ) async -> WKNavigationActionPolicy {
        guard let frame = action.targetFrame else { return .cancel }
        if frame.isMainFrame { return action.request.url == Self.home ? .allow : .cancel }
        return .allow
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        isReady = false
        webView.load(URLRequest(url: Self.home))
    }
}

/// A web view whose menu over a selection begins with the app's own moves.
final class SelectableWebView: WKWebView {
    /// What can be done with a selection here.
    enum Offer { case highlight, comment, nothing }

    var offer = Offer.highlight
    var onHighlight: (_ withNote: Bool) -> Void = { _ in }
    var onComment: () -> Void = {}

    override func buildMenu(with builder: any UIMenuBuilder) {
        super.buildMenu(with: builder)
        if let own { builder.insertSibling(own, beforeMenu: .standardEdit) }
    }

    private var own: UIMenu? {
        switch offer {
        case .nothing: return nil
        case .comment:
            let comment = UIAction(title: "Comment", image: UIImage(systemName: "text.bubble")) {
                [weak self] _ in self?.onComment()
            }
            return UIMenu(options: .displayInline, children: [comment])
        case .highlight: break
        }
        let highlight = UIAction(title: "Highlight", image: UIImage(systemName: "highlighter")) {
            [weak self] _ in self?.onHighlight(false)
        }
        let note = UIAction(title: "Add note", image: UIImage(systemName: "square.and.pencil")) {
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
