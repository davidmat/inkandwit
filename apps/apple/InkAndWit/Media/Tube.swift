import UIKit
import WebKit

/// YouTube's own player, which has to be told which app it plays in: a page of its own with the
/// app's identifier as its address, since YouTube refuses one that does not say who it is.
final class Tube: NSObject {
    struct Said {
        var at: Double?
        var length: Double?
        var isPlaying: Bool?
    }

    let view: WKWebView
    var onSaid: (Said) -> Void = { _ in }
    private(set) var isHeard = false
    private let home: URL

    /// It plays as soon as it can.
    init(video: String, from: Double) {
        let name = (Bundle.main.bundleIdentifier ?? "app.inkandwit").lowercased()
        home = URL(string: "https://\(name)")!
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        view.configuration.userContentController.add(Handler(self), name: "player")
        view.navigationDelegate = self
        view.isOpaque = false
        view.backgroundColor = .black
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.loadHTMLString(page(video, Int(from)), baseURL: home)
    }

    func command(_ name: String, _ arguments: [Any] = []) {
        Task {
            _ = try? await view.callAsyncJavaScript(
                "command(name, values)", arguments: ["name": name, "values": arguments],
                contentWorld: .page)
        }
    }

    private func page(_ video: String, _ from: Int) -> String {
        let id = Self.id(video)
        let origin = home.absoluteString
        return """
            <!doctype html>
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <style>
              html, body, iframe { background: #000; border: 0; display: block; height: 100%;
                margin: 0; width: 100%; }
            </style>
            <iframe id="player" title="Video player" allowfullscreen
              allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
              referrerpolicy="strict-origin-when-cross-origin"
              src="https://www.youtube-nocookie.com/embed/\(id)?enablejsapi=1&playsinline=1&origin=\(origin)&start=\(from)&autoplay=1"></iframe>
            <script>
              const frame = document.getElementById("player");
              const tell = (said) => frame.contentWindow.postMessage(
                JSON.stringify(said), "https://www.youtube-nocookie.com");
              const command = (func, args) => tell({ event: "command", func, args });
              let heard = false;
              let tries = 0;
              const asking = setInterval(() => {
                if (heard || ++tries > 120) clearInterval(asking);
                else tell({ event: "listening" });
              }, 250);
              addEventListener("message", (event) => {
                if (event.source !== frame.contentWindow || typeof event.data !== "string") return;
                let said;
                try { said = JSON.parse(event.data); } catch { return; }
                heard = true;
                const about = said.event === "infoDelivery" ? said.info ?? {} : {};
                webkit.messageHandlers.player.postMessage({
                  at: about.currentTime ?? null, length: about.duration ?? null,
                  state: about.playerState ?? null });
              });
            </script>
            """
    }

    /// An id is letters, digits, dashes and underscores: nothing else of it reaches an address.
    private static func id(_ video: String) -> String {
        video.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
    }

    /// The video's still picture, which stands there until it is played.
    static func still(of video: String) -> URL? {
        URL(string: "https://i.ytimg.com/vi/\(id(video))/hqdefault.jpg")
    }

    fileprivate func said(_ body: Any) {
        guard let body = body as? [String: Any] else { return }
        isHeard = true
        // 1 is playing, 2 paused, 0 at its end; 3 waits for more of the video, which is no stop.
        let state = body["state"] as? Int
        onSaid(
            Said(
                at: body["at"] as? Double, length: body["length"] as? Double,
                isPlaying: state == 1 ? true : state == 0 || state == 2 ? false : nil))
    }

    /// Held weakly, so a player that was closed goes away.
    private final class Handler: NSObject, WKScriptMessageHandler {
        weak var tube: Tube?
        init(_ tube: Tube) { self.tube = tube }

        func userContentController(
            _ controller: WKUserContentController, didReceive message: WKScriptMessage
        ) {
            guard message.frameInfo.isMainFrame else { return }
            tube?.said(message.body)
        }
    }
}

extension Tube: WKNavigationDelegate {
    /// What the player links to, like the video's own page, opens outside the app.
    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction
    ) async -> WKNavigationActionPolicy {
        if let frame = action.targetFrame, !frame.isMainFrame { return .allow }
        guard let url = action.request.url else { return .cancel }
        if action.targetFrame != nil, url.host() == home.host() || url.scheme == "about" {
            return .allow
        }
        if url.scheme == "https" { await UIApplication.shared.open(url) }
        return .cancel
    }
}
