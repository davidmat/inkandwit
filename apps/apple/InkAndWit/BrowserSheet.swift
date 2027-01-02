import SwiftUI
import WebKit

/// A browser for a page the library could not read (decision 1117): the member passes the sign-in
/// or the check that stood in the way, and keeps the page as it then stands there.
@Observable
final class Browser: NSObject {
    let view: WKWebView
    private(set) var isLoading = false
    private(set) var canGoBack = false
    private(set) var host: String?
    private(set) var failure: String?
    private(set) var isKeeping = false
    @ObservationIgnored private let address: URL

    init(_ address: URL) {
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        // What a site keeps about its visitor stays on this phone until the member signs out.
        configuration.websiteDataStore = .default()
        view = WKWebView(frame: .zero, configuration: configuration)
        self.address = address
        super.init()
        host = address.host()
        view.allowsBackForwardNavigationGestures = true
        view.navigationDelegate = self
        view.uiDelegate = self
        view.load(URLRequest(url: address))
    }

    private func look() {
        isLoading = view.isLoading
        canGoBack = view.canGoBack
        host = view.url?.host() ?? host
    }

    func reload() {
        failure = nil
        // One that never opened has nothing to reload.
        if view.url == nil { view.load(URLRequest(url: address)) } else { view.reload() }
    }

    /// Whether an address is of another site than the item's: a sign-in elsewhere, or a link that
    /// was followed. A site's own names are the same one: `members.example.com` of `example.com`.
    /// Two names beside each other are not, since `a.github.io` and `b.github.io` are two people's.
    static func isElsewhere(_ address: URL?, than item: String) -> Bool {
        func site(_ url: URL?) -> String? {
            guard let host = url?.host()?.lowercased() else { return nil }
            return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        }
        guard let here = site(address), let there = site(URL(string: item)) else { return false }
        return here != there && !here.hasSuffix(".\(there)") && !there.hasSuffix(".\(here)")
    }

    /// Sends the page as it stands here to the item it is of. True when the API has it.
    func keep(_ item: Item, with api: API) async -> Bool {
        guard !isKeeping else { return false }
        isKeeping = true
        failure = nil
        defer { isKeeping = false }
        do {
            guard let html = try await page() else {
                failure = String(localized: "This page is too large to keep.")
                return false
            }
            _ = try await api.save(item.url, html: html)
            return true
        } catch let failure as Failure {
            self.failure = failure.words
        } catch {
            failure = String(localized: "This page could not be read. Reload it and try again.")
        }
        return false
    }

    /// The page as it is shown, by the script the share sheet runs in Safari. It runs in a world of
    /// its own, which the page's scripts cannot reach.
    private func page() async throws -> String? {
        guard let file = Bundle.main.url(forResource: "keep", withExtension: "js", subdirectory: "Reader")
        else { return nil }
        let script = try String(contentsOf: file, encoding: .utf8)
        let found = try await view.callAsyncJavaScript(
            script
                + "\nreturn await new Promise((done) => ExtensionPreprocessingJS.run({ completionFunction: done }));",
            arguments: [:], in: nil, contentWorld: .world(name: "keep"))
        return (found as? [String: Any])?["html"] as? String
    }

    /// The end of a session takes what the sites kept as well: whoever signs in next may be another.
    static func forget() {
        WKWebsiteDataStore.default().removeData(
            ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast
        ) {}
    }

    static func isPage(_ address: URL?) -> Bool {
        ["https", "http", "about", "blob", "data"].contains(address?.scheme?.lowercased())
    }
}

extension Browser: WKNavigationDelegate, WKUIDelegate {
    /// It opens pages. An address that starts another app does nothing here.
    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction
    ) async -> WKNavigationActionPolicy {
        Self.isPage(action.request.url) ? .allow : .cancel
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation?) {
        look()
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation?) {
        failure = nil
        look()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation?) { look() }

    func webView(
        _ webView: WKWebView, didFail navigation: WKNavigation?, withError error: Error
    ) { look() }

    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation?,
        withError error: Error
    ) {
        look()
        // A page that leads to another one while it loads is no failure.
        guard (error as NSError).code != NSURLErrorCancelled, (error as NSError).code != 102 else {
            return
        }
        failure = String(localized: "This page did not open. Check your connection, or open it in Safari.")
    }

    /// What asks for a window of its own opens in this one.
    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
        for action: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if action.targetFrame == nil, Self.isPage(action.request.url) { webView.load(action.request) }
        return nil
    }
}

struct BrowserSheet: View {
    let item: Item
    /// The page was sent, and the item is being read again.
    let kept: () -> Void

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var browser: Browser
    @State private var isAsking = false

    init(item: Item, address: URL, kept: @escaping () -> Void) {
        self.item = item
        self.kept = kept
        _browser = State(wrappedValue: Browser(address))
    }

    var body: some View {
        NavigationStack {
            Page(view: browser.view)
                .ignoresSafeArea(edges: .bottom)
                .safeAreaBar(edge: .bottom) { bar }
                .navigationTitle(browser.host ?? "")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Close", systemImage: "xmark", role: .close) { dismiss() }
                            .barSign().keyboardShortcut(.cancelAction)
                    }
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        if browser.canGoBack {
                            Button("Back", systemImage: "chevron.backward") { browser.view.goBack() }
                                .barSign()
                        }
                        Button("Reload", systemImage: "arrow.clockwise") { browser.reload() }
                            .barSign()
                        Button("Open in Safari", systemImage: "safari") {
                            if let url = browser.view.url ?? URL(string: item.url) { openURL(url) }
                        }
                        .barSign()
                    }
                }
        }
        .interactiveDismissDisabled(browser.isKeeping)
    }

    private var bar: some View {
        VStack(spacing: 10) {
            Text(
                browser.failure
                    ?? String(
                        localized:
                            "Sign in or pass the check if the page asks for it. When you see the text, keep it."
                    )
            )
            .font(.meta)
            .foregroundStyle(browser.failure == nil ? Ink.inkMuted : Ink.danger)
            .multilineTextAlignment(.center)
            Button(browser.isKeeping ? "Keeping…" : "Keep this page") {
                if Browser.isElsewhere(browser.view.url, than: item.url) {
                    isAsking = true
                } else {
                    keep()
                }
            }
            .buttonStyle(FilledButton())
            .disabled(browser.isKeeping || browser.isLoading)
            .confirmationDialog(
                "This page is on another site than the one you saved. It becomes the text of that one.",
                isPresented: $isAsking, titleVisibility: .visible
            ) {
                Button("Keep it") { keep() }
            }
        }
        .padding(Theme.margin)
        .frame(maxWidth: .infinity)
        .floating()
        .padding(.horizontal, Theme.margin)
        .padding(.bottom, 8)
    }

    private func keep() {
        Task {
            guard await browser.keep(item, with: app.api) else { return }
            app.notice = Notice(words: String(localized: "Kept. It is being read now."))
            dismiss()
            kept()
        }
    }

    private struct Page: UIViewRepresentable {
        let view: WKWebView
        func makeUIView(context: Context) -> WKWebView { view }
        func updateUIView(_ view: WKWebView, context: Context) {}
    }
}
