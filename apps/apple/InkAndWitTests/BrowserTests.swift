import Foundation
import Testing
import WebKit

@testable import InkAndWit

@MainActor struct BrowserTests {
    @Test func aPageIsKeptAsItStandsForTheItemItIsOf() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        await library.sync()
        let item = try #require(library.kept.item("a"))
        var sent: [String: Any] = [:]
        server.instead = { asked in
            guard asked.method == "POST", asked.path == "/items" else { return nil }
            sent = asked.body
            return (#"{"id":"a","type":"article","status":"queued","shelf":"reading"}"#, 202)
        }
        let browser = Browser(try #require(URL(string: "about:blank")))
        browser.view.loadHTMLString(
            "<title>Signed in</title><p id='p'>before</p><script>p.textContent = 'For members'</script>",
            baseURL: URL(string: "https://example.com/sign-in"))
        try await wait { (try? await browser.view.evaluateJavaScript("p.textContent")) as? String == "For members" }
        #expect(await browser.keep(item, with: library.api))
        #expect(sent["url"] as? String == item.url)
        #expect((sent["html"] as? String)?.contains("For members") == true)
    }

    @Test func aRefusalIsSaidAndThePageStays() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        await library.sync()
        let item = try #require(library.kept.item("a"))
        server.instead = { $0.method == "POST" ? (#"{"error":"It was a bot check."}"#, 422) : nil }
        let browser = Browser(try #require(URL(string: "about:blank")))
        try await wait { !browser.view.isLoading }
        #expect(await !browser.keep(item, with: library.api))
        #expect(browser.failure != nil && !browser.isKeeping)
    }

    @Test func anAddressOfAnotherAppIsNoPage() {
        #expect(Browser.isPage(URL(string: "https://example.com")))
        #expect(!Browser.isPage(URL(string: "itms-apps://example.com")))
        #expect(!Browser.isPage(nil))
    }

    @Test func aPageOfAnotherSiteIsAskedAbout() {
        let item = "https://www.example.com/story"
        #expect(Browser.isElsewhere(URL(string: "https://login.example.org/"), than: item))
        #expect(!Browser.isElsewhere(URL(string: "https://Example.com/story?ok"), than: item))
        #expect(!Browser.isElsewhere(URL(string: "https://members.example.com/story"), than: item))
        #expect(Browser.isElsewhere(URL(string: "https://b.github.io/"), than: "https://a.github.io/"))
        #expect(Browser.isElsewhere(URL(string: "https://notexample.com/"), than: item))
        #expect(!Browser.isElsewhere(URL(string: "about:blank"), than: item))
        #expect(!Browser.isElsewhere(nil, than: item))
    }

    private func wait(for isSo: () async -> Bool) async throws {
        for _ in 0..<100 {
            if await isSo() { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        Issue.record("it did not come")
    }
}
