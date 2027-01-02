import SwiftUI
import WebKit

/// The pages that turned the library's server away, opened by the phone itself (decision 1971): the
/// member saved them and could open each in Safari, so the app does that for them, out of sight, and
/// sends what it shows. A page that asks for a sign-in or a check is left at once. Nothing here
/// answers one: it waits for the member, who sees the page as soon as they open the item.
@Observable
final class Visits {
    /// What an address showed.
    enum Sight: Equatable { case page(String), asks, away }
    typealias Look = (Item, URL) async -> Sight

    /// The item whose page is being opened.
    private(set) var now: String?
    /// The page itself, which has to be somewhere on the screen to be drawn.
    private(set) var view: WKWebView?
    /// The items that were tried on this phone, and whether their page asked for the member.
    private var tried: [String: Bool]
    /// What could not be reached is tried again when the app is opened again.
    @ObservationIgnored private var unreached: Set<String> = []
    @ObservationIgnored private let settings: UserDefaults
    @ObservationIgnored private let look: Look?
    @ObservationIgnored private(set) var running: Task<Void, Never>?
    private static let key = "visits"

    init(settings: UserDefaults = .standard, look: Look? = nil) {
        self.settings = settings
        self.look = look
        tried = settings.dictionary(forKey: Self.key) as? [String: Bool] ?? [:]
    }

    /// What an answer that refuses says. One that is busy or broken says nothing of who may read the
    /// page, so it is tried another time.
    static func sight(of status: Int) -> Sight {
        status >= 500 || status == 408 || status == 429 ? .away : .asks
    }

    func asks(_ item: String) -> Bool { tried[item] == true }

    /// Opens what was refused lately, one page after the other.
    func go(_ library: Library) {
        guard running == nil, next(in: library) != nil else { return }
        running = Task {
            while !Task.isCancelled, let item = next(in: library), let address = URL(string: item.url) {
                await visit(item, address, library)
            }
            // One that was stopped has been let go of already, and another may run by now.
            if !Task.isCancelled { running = nil }
        }
    }

    /// The newest that was not tried. One from long ago is not opened unasked.
    private func next(in library: Library) -> Item? {
        let week = (Date.now.timeIntervalSince1970 - 7 * 24 * 3_600) * 1_000
        return library.kept.items(limit: 30).first {
            $0.status == .failed && $0.refused == true && $0.updatedAt > week && tried[$0.id] == nil
                && !unreached.contains($0.id) && Browser.isPage(URL(string: $0.url))
        }
    }

    private func visit(_ item: Item, _ address: URL, _ library: Library) async {
        now = item.id
        let sight = await (look ?? open)(item, address)
        // Signed out or left meanwhile: nothing is sent, and it is tried another time.
        guard !Task.isCancelled else { return }
        var outcome = sight
        if case .page(let html) = sight, library.kept.item(item.id)?.status == .failed {
            do {
                _ = try await library.api.save(item.url, html: html)
            } catch let failure as Failure where failure.status == 422 {
                // The library saw that it was a check, or no article.
                outcome = .asks
            } catch {
                // No connection, a session that ended, a full day: none says anything of the page.
                outcome = .away
            }
            guard !Task.isCancelled else { return }
        }
        switch outcome {
        case .away: unreached.insert(item.id)
        case .asks: remember(item.id, asks: true)
        case .page:
            remember(item.id, asks: false)
            await library.sync()
            guard !Task.isCancelled else { return }
        }
        now = nil
    }

    private func open(_ item: Item, _ address: URL) async -> Sight {
        let visit = Visit()
        view = visit.view
        defer { if view === visit.view { view = nil } }
        return await visit.look(at: address, of: item)
    }

    private func remember(_ item: String, asks: Bool) {
        // What is older than the newest hundreds is looked at by nobody.
        if tried.count >= 300 { tried = tried.filter { $0.value } }
        if tried.count >= 300 { tried = [:] }
        tried[item] = asks
        settings.set(tried, forKey: Self.key)
    }

    /// The app is left: iOS would stop the page halfway.
    func stop() {
        running?.cancel()
        running = nil
        view?.stopLoading()
        view = nil
        now = nil
        unreached = []
    }

    func clear() {
        stop()
        tried = [:]
        settings.removeObject(forKey: Self.key)
    }
}

/// One page, opened as any visitor's browser opens it.
private final class Visit: NSObject, WKNavigationDelegate {
    let view: WKWebView
    private var status: Int?
    private var hasFailed = false

    override init() {
        let configuration = WKWebViewConfiguration()
        // What the member passed or signed in to on "Open the page" holds here too.
        configuration.websiteDataStore = .default()
        configuration.allowsInlineMediaPlayback = true
        // Nothing may be heard of a page nobody sees.
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        view = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        view.navigationDelegate = self
    }

    func look(at address: URL, of item: Item) async -> Visits.Sight {
        view.load(URLRequest(url: address))
        var before = -1
        for turn in 0..<50 {
            guard (try? await Task.sleep(for: .milliseconds(500))) != nil, !hasFailed else { return .away }
            if let status, status >= 400 {
                view.stopLoading()
                return Visits.sight(of: status)
            }
            // A page may lead past another site on its way, and some never say that they are done.
            guard status != nil, !view.isLoading || turn > 20 else { continue }
            if Browser.isElsewhere(view.url, than: item.url) { return .asks }
            let length = await Browser.length(of: view)
            if length >= Browser.enough, length == before {
                guard let html = try? await Browser.html(of: view) else { return .asks }
                return .page(html)
            }
            before = length
        }
        return status == nil ? .away : .asks
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction
    ) async -> WKNavigationActionPolicy {
        Browser.isPage(action.request.url) ? .allow : .cancel
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse
    ) async -> WKNavigationResponsePolicy {
        guard response.isForMainFrame else { return .allow }
        let code = (response.response as? HTTPURLResponse)?.statusCode ?? 200
        status = code
        // A check is not even begun: it is the member's to pass.
        return code < 400 && response.canShowMIMEType ? .allow : .cancel
    }

    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation?,
        withError error: Error
    ) {
        // A page that leads to another one, and one that was refused above, are no failure.
        let code = (error as NSError).code
        if code != NSURLErrorCancelled, code != 102 { hasFailed = true }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { hasFailed = true }
}

/// Where the page is drawn: behind everything, as large as a phone, and for nobody to find.
struct VisitedPage: View {
    let view: WKWebView?

    var body: some View {
        if let view {
            Holder(view: view)
                .id(ObjectIdentifier(view))
                .frame(width: 390, height: 844)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }

    private struct Holder: UIViewRepresentable {
        let view: WKWebView
        func makeUIView(context: Context) -> WKWebView { view }
        func updateUIView(_ view: WKWebView, context: Context) {}
    }
}
