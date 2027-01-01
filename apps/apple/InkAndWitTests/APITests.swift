import Foundation
import Testing
import UIKit

@testable import InkAndWit

/// Answers what a test says, and keeps what was asked.
final class StandIn: Transport {
    var answer: (URLRequest) throws -> (String, Int)
    private(set) var asked: [URLRequest] = []

    init(_ answer: @escaping (URLRequest) throws -> (String, Int)) { self.answer = answer }

    func send(_ request: URLRequest) async throws -> (Data, Int) {
        asked.append(request)
        let (body, status) = try answer(request)
        return (Data(body.utf8), status)
    }
}

private let base = URL(string: "https://api.example")!

struct APITests {
    @Test func sendsTheSessionAndKeepsEachPartOfAPathOnePart() async throws {
        let door = StandIn { _ in ("", 204) }
        let api = API(base: base, transport: door)
        api.token = "app.secret"
        try await api.run("DELETE", ["items", "a/../b?c"])
        #expect(door.asked[0].url?.absoluteString == "https://api.example/items/a%2F..%2Fb%3Fc")
        #expect(door.asked[0].httpMethod == "DELETE")
        #expect(door.asked[0].value(forHTTPHeaderField: "Authorization") == "Bearer app.secret")
    }

    @Test func leavesOutWhatIsNotAsked() {
        let api = API(base: base, transport: StandIn { _ in ("", 200) })
        #expect(
            api.address(["items"], ["shelf": "reading", "before": nil]).absoluteString
                == "https://api.example/items?shelf=reading")
        #expect(
            api.address(["search"], ["q": "a&b +c"]).absoluteString
                == "https://api.example/search?q=a%26b%20%2Bc")
    }

    @Test func saysAFailureInTheAppsWords() async {
        let api = API(base: base, transport: StandIn { _ in (#"{"error":"You are resting."}"#, 403) })
        await #expect(throws: Failure(words: "You are resting.", status: 403)) { try await api.me() }
        let broken = API(base: base, transport: StandIn { _ in ("<html>", 502) })
        await #expect(throws: Failure.unanswered(502)) { try await broken.me() }
        let away = API(base: base, transport: StandIn { _ in throw URLError(.notConnectedToInternet) })
        await #expect(throws: Failure.unreachable) { try await away.me() }
    }

    @Test func tellsWhenTheSessionEnded() async {
        let api = API(base: base, transport: StandIn { _ in (#"{"error":"sign in first"}"#, 401) })
        var ended = 0
        api.onSessionEnded = { ended += 1 }
        _ = try? await api.me()
        #expect(ended == 0, "nobody was signed in")
        api.token = "app.secret"
        _ = try? await api.me()
        #expect(ended == 1)
    }

    @Test func readsAValueItDoesNotKnow() throws {
        let sent = Data(#"{"id":"x","type":"hologram","status":"ready"}"#.utf8)
        let saved = try JSONDecoder().decode(SaveResponse.self, from: sent)
        #expect(saved.type.rawValue == "hologram")
        #expect(saved.type.words == "Article")
        #expect(saved.shelf == nil)
    }
}

struct SignInTests {
    @Test func makesTheChallengeOfTheStandard() {
        // RFC 7636, appendix B, whose challenge is the base64url of this digest.
        let digest: [UInt8] = [
            19, 211, 30, 150, 26, 26, 216, 236, 47, 22, 177, 12, 76, 152, 46, 8, 118, 168, 120, 173,
            109, 241, 68, 86, 110, 225, 137, 74, 203, 112, 249, 195,
        ]
        #expect(
            SignInRequest.base64url(Data(digest)) == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
        let request = SignInRequest()
        #expect(request.verifier.count == 43)
        #expect(request.challenge.count == 43)
        #expect(request.verifier != SignInRequest().verifier)
    }

    @Test func beginsWhereAnAccountIsMadeForSomebodyNew() {
        let request = SignInRequest()
        let asked = request.address(api: base).absoluteString
        #expect(!asked.contains("join"))
        #expect(request.address(api: base, asNew: true).absoluteString == asked + "&join=1")
    }

    @Test func takesTheCodeOnlyInAnswerToItsOwnQuestion() {
        let request = SignInRequest()
        let mine = URL(string: "inkandwit://signed-in?code=abc&state=\(request.state)")!
        let other = URL(string: "inkandwit://signed-in?code=abc&state=another")!
        #expect(request.code(in: mine) == "abc")
        #expect(request.code(in: other) == nil)
    }

    @Test func keepsTheSessionInTheKeychain() {
        let store = SessionStore(service: "test.\(UUID())")
        #expect(store.read() == nil)
        #expect(store.write("one"))
        #expect(store.write("two"))
        #expect(store.read() == "two")
        store.delete()
        #expect(store.read() == nil)
    }
}

struct WordsTests {
    private let now = Date(timeIntervalSince1970: 1_797_000_000)
    private func ago(_ seconds: Double) -> String {
        age(of: (now.timeIntervalSince1970 - seconds) * 1000, now: now)
    }

    @Test func saysHowLongAgo() {
        #expect(ago(20) == "just now")
        #expect(ago(12 * 60) == "12\u{A0}min\u{A0}ago")
        #expect(ago(3 * 3600) == "3\u{A0}h\u{A0}ago")
        #expect(ago(2 * 86400) == "2\u{A0}d\u{A0}ago")
        #expect(!ago(30 * 86400).contains("ago"))
    }

    @Test func findsTheLinkInWhatWasPasted() {
        #expect(link(in: "Read this: https://example.com/a?b=c now") == "https://example.com/a?b=c")
        #expect(link(in: "example.com/page") == "https://example.com/page")
        #expect(link(in: "http://example.com") == "http://example.com")
        #expect(link(in: "nothing here") == nil)
        #expect(link(in: "someone@example.com") == nil)
    }

    @Test func offersEachShelfItsMoves() {
        #expect(Shelf.reading.moves == [.done, .archive, .keep])
        #expect(Shelf.reference.moves == [.back, .archive])
        #expect(Shelf.done.moves == [.unread, .archive])
    }

    @Test func tellsAPictureByItsBytes() {
        #expect(Pictures.kind(of: Data([0x89, 0x50, 0x4E, 0x47, 0, 0, 0, 0])) == "image/png")
        #expect(Pictures.kind(of: Data("RIFF0000WEBPVP8 ".utf8)) == "image/webp")
        #expect(Pictures.kind(of: Data("<!doctype html><p>no".utf8)) == nil)
    }
}

struct FontTests {
    @Test func theTypefacesAreInTheApp() {
        for name in [
            "BricolageGrotesque-SemiBold", "BricolageGrotesque-Bold", "BricolageGrotesque-ExtraBold",
            "Spectral-Regular", "Spectral-Italic", "Spectral-SemiBold",
        ] {
            #expect(UIFont(name: name, size: 17)?.fontName == name, "\(name)")
        }
    }
}
