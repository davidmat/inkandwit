import Foundation
import Testing
import WebKit

@testable import InkAndWit

@MainActor struct VisitsTests {
    private let settings = UserDefaults(suiteName: "visits.\(UUID())")!

    /// A library with one page that turned the server away, and one that only failed.
    private func refused(_ server: Server) async -> Library {
        for id in ["a", "b"] {
            server.save(id, created: Date.now.timeIntervalSince1970 * 1_000)
            server.items[id]?.status = .failed
        }
        server.items["a"]?.refused = true
        let library = server.library()
        await library.sync()
        return library
    }

    private func sent(_ server: Server) -> [String?] {
        server.asked.filter { $0.method == "POST" && $0.path == "/items" }.map { $0.body["html"] as? String }
    }

    private let taken = (#"{"id":"a","type":"article","status":"queued","shelf":"reading"}"#, 202)

    @Test func aPageThatTurnedTheServerAwayIsOpenedAndSentUnasked() async throws {
        let server = Server()
        let library = await refused(server)
        server.instead = { [taken] asked in
            guard asked.method == "POST", asked.path == "/items" else { return nil }
            server.items["a"]?.status = .queued
            return taken
        }
        var opened: [String] = []
        let visits = Visits(settings: settings) { item, _ in
            opened.append(item.id)
            return .page("<p>As the phone sees it</p>")
        }
        visits.go(library)
        await visits.running?.value
        #expect(opened == ["a"])
        #expect(sent(server) == ["<p>As the phone sees it</p>"])
        #expect(!visits.asks("a") && visits.now == nil)
    }

    @Test func aPageThatAsksForTheMemberIsLeftForThem() async throws {
        let server = Server()
        let library = await refused(server)
        var times = 0
        let look: Visits.Look = { _, _ in
            times += 1
            return .asks
        }
        let visits = Visits(settings: settings, look: look)
        visits.go(library)
        await visits.running?.value
        #expect(visits.asks("a") && !visits.asks("b"))
        #expect(sent(server).isEmpty)
        // Not again, nor after the app was started anew, which still knows that it asks.
        let later = Visits(settings: settings, look: look)
        later.go(library)
        #expect(later.running == nil && later.asks("a") && times == 1)
        // The next member of this phone begins with nothing.
        later.clear()
        #expect(!Visits(settings: settings).asks("a"))
    }

    @Test func aPageTheLibraryTakesForACheckAsksForTheMemberToo() async throws {
        let server = Server()
        let library = await refused(server)
        server.instead = { $0.method == "POST" ? (#"{"error":"It was a bot check."}"#, 422) : nil }
        let visits = Visits(settings: settings) { _, _ in .page("<p>One moment</p>") }
        visits.go(library)
        await visits.running?.value
        #expect(visits.asks("a"))
    }

    @Test(arguments: [401, 403, 426, 503])
    func aRefusalThatSaysNothingOfThePageIsNotHeldAgainstIt(status: Int) async throws {
        let server = Server()
        let library = await refused(server)
        server.instead = { $0.method == "POST" ? (#"{"error":"Not now."}"#, status) : nil }
        let visits = Visits(settings: settings) { _, _ in .page("<p>The article</p>") }
        visits.go(library)
        await visits.running?.value
        #expect(!visits.asks("a"))
        #expect(settings.dictionary(forKey: "visits") == nil, "it is tried again another time")
    }

    @Test func whatCouldNotBeReachedIsTriedWhenTheAppIsOpenedAgain() async throws {
        let server = Server()
        let library = await refused(server)
        var times = 0
        let visits = Visits(settings: settings) { _, _ in
            times += 1
            return .away
        }
        visits.go(library)
        await visits.running?.value
        visits.go(library)
        await visits.running?.value
        #expect(times == 1 && !visits.asks("a"))
        visits.stop()
        visits.go(library)
        await visits.running?.value
        #expect(times == 2)
    }

    @Test func nothingIsSentOnceTheAppWasLeft() async throws {
        let server = Server()
        let library = await refused(server)
        var visits: Visits?
        visits = Visits(settings: settings) { _, _ in
            visits?.stop()
            return .page("<p>Too late</p>")
        }
        visits?.go(library)
        let running = visits?.running
        await running?.value
        #expect(sent(server).isEmpty && visits?.now == nil)
    }

    @Test func aBusySiteIsTriedAnotherTime() {
        for status in [408, 429, 500, 503] { #expect(Visits.sight(of: status) == .away) }
        for status in [401, 403, 404, 451] { #expect(Visits.sight(of: status) == .asks) }
    }

    @Test func thePageIsKeptByItselfOnlyOnceSomethingWasPassed() throws {
        let address = try #require(URL(string: "https://example.com/story"))
        let check = URL(string: "https://example.com/story?token=1")
        func browser(_ steps: (URL?, Int, Bool)...) -> Bool {
            let browser = Browser(URL(string: "https://example.com/story")!)
            browser.view.stopLoading()
            for (shown, status, back) in steps {
                browser.arrived(at: shown, status: status, goingBack: back)
            }
            return browser.hasPassed
        }
        #expect(!browser((address, 200, false)), "nothing stood in the way: the member says when")
        #expect(browser((address, 403, false), (check, 200, false)))
        #expect(browser((URL(string: "https://login.example.org/"), 200, false), (address, 200, false)))
        #expect(!browser((address, 403, false), (URL(string: "https://example.com/"), 200, false)))
        #expect(!browser((URL(string: "https://example.com/other"), 200, false), (address, 200, true)))
    }
}
