import Foundation
import Testing

@testable import InkAndWit

/// The pictures of texts, kept on the phone to be there without a connection.
struct PicturesTests {
    private static let png = Data([0x89, 0x50, 0x4E, 0x47, 0, 0, 0, 0])

    /// A picture of this many bytes.
    private static func picture(_ size: Int) -> Data { png + Data(count: size - png.count) }

    /// What was asked of the sites, from any thread.
    private nonisolated final class Sites: @unchecked Sendable {
        private let lock = NSLock()
        private var all: [(address: String, isAhead: Bool)] = []
        private var away = false
        var asked: [String] { lock.withLock { all.map(\.address) } }
        var ahead: [Bool] { lock.withLock { all.map(\.isAhead) } }
        func goAway() { lock.withLock { away = true } }
        func answer(_ address: URL, _ isAhead: Bool) throws -> Data? {
            try lock.withLock {
                if away { throw URLError(.notConnectedToInternet) }
                all.append((address.absoluteString, isAhead))
                return address.path().hasSuffix("none.png") ? nil : Data([0x89, 0x50, 0x4E, 0x47, 0])
            }
        }
    }

    private func pictures(room: Int = 250, _ sites: Sites = Sites()) -> Pictures {
        Pictures(
            folder: URL.temporaryDirectory.appending(path: "pictures-\(UUID().uuidString)"), room: room
        ) { try sites.answer($0, $1) }
    }

    @Test func theOnesShownLongestAgoMakeRoomForTheNewest() {
        let pictures = pictures()
        for name in ["a", "b"] {
            #expect(pictures.keep(Self.picture(100), "/\(name)", of: "i", turn: 0))
            Thread.sleep(forTimeInterval: 0.02)
        }
        #expect(pictures.held("/a", of: "i") != nil)
        Thread.sleep(forTimeInterval: 0.02)
        #expect(pictures.keep(Self.picture(100), "/c", of: "j", turn: 0))
        #expect(pictures.has("/a", of: "i") && pictures.has("/c", of: "j"))
        #expect(!pictures.has("/b", of: "i"))
        #expect(!pictures.keep(Self.picture(300), "/d", of: "j", turn: 0), "larger than all the room")
        #expect(pictures.has("/a", of: "i"), "and nothing left for it")
    }

    @Test func readingAheadTakesNoRoomFromWhatItJustBrought() {
        let pictures = pictures()
        #expect(pictures.keep(Self.picture(100), "/old", of: "i", turn: 0))
        Thread.sleep(forTimeInterval: 0.02)
        let start = Date.now
        #expect(pictures.keep(Self.picture(100), "/a", of: "i", turn: 0, since: start))
        #expect(pictures.keep(Self.picture(100), "/b", of: "i", turn: 0, since: start))
        #expect(!pictures.has("/old", of: "i"))
        #expect(!pictures.keep(Self.picture(100), "/c", of: "i", turn: 0, since: start))
        #expect(pictures.has("/a", of: "i") && pictures.has("/b", of: "i"))
    }

    @Test func theyAreThereWhenTheAppIsOpenedAgainAndGoneAfterSigningOut() {
        let folder = URL.temporaryDirectory.appending(path: "pictures-\(UUID().uuidString)")
        #expect(Pictures(folder: folder).keep(Self.png, "/a", of: "i", turn: 0))
        let again = Pictures(folder: folder, room: 12)
        #expect(again.held("/a", of: "i") == Self.png)
        // What was there before counts.
        #expect(again.keep(Self.png, "/b", of: "j", turn: 0) && !again.has("/a", of: "i"))
        again.clear()
        #expect(again.held("/b", of: "j") == nil)
        #expect(!again.keep(Self.png, "/b", of: "j", turn: 0), "asked for by who left")
        #expect(!FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)))
    }

    @Test func thoseOfWhatIsGoneGoToo() {
        let pictures = pictures()
        for owner in ["a", "b"] { pictures.keep(Self.png, "/x", of: owner, turn: 0) }
        pictures.only { $0 == "b" }
        #expect(!pictures.has("/x", of: "a") && pictures.has("/x", of: "b"))
    }

    @Test func aTextNamesItsPicturesWhereverTheyStand() async {
        let text = """
            {"blocks":[{"type":"image","src":"http://a.example/1.png"},
            {"type":"list","items":[[{"type":"image","src":"/items/x/assets/2.png"}]]},
            {"type":"image","src":"data:image/png;base64,AA"},{"type":"image","src":"http://a.example/1.png"},
            {"type":"paragraph","content":[{"text":"no"}]}]}
            """
        #expect(
            await Pictures.named(in: Data(text.utf8)) == ["http://a.example/1.png", "/items/x/assets/2.png"])
        #expect(Pictures.address("http://a.example/1.png?a=b%2Fc")?.absoluteString
            == "https://a.example/1.png?a=b%2Fc")
        #expect(Pictures.address("file:///etc/passwd") == nil)
    }

    private func read(_ server: Server, _ pictures: Pictures, isSparing: Bool = false) async throws -> Library {
        server.save("a")
        server.instead = { asked in
            asked.path == "/items/a/content"
                ? (#"{"itemId":"a","blocks":[{"type":"image","src":"http://s.example/none.png"},{"type":"image","src":"http://s.example/1.png"}]}"#, 200)
                : nil
        }
        let library = server.library(files: .temporary(pictures: pictures))
        library.isSparing = isSparing
        await library.refresh()
        return library
    }

    @Test func aTextReadAheadHasItsPicturesWithoutAConnection() async throws {
        let sites = Sites()
        let pictures = pictures(sites)
        let library = try await read(Server(), pictures)
        for _ in 0..<100 where !pictures.has("http://s.example/1.png", of: "a") {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(sites.asked == ["https://s.example/none.png", "https://s.example/1.png"])
        #expect(sites.ahead == [true, true])
        sites.goAway()
        let shown = await pictures.picture(
            "http://s.example/1.png", of: "a", turn: pictures.turn, own: { _ in nil })
        #expect(shown != nil)
        let other = await pictures.picture(
            "http://s.example/2.png", of: "a", turn: pictures.turn, own: { _ in nil })
        #expect(other == nil)
        library.leave(withChanges: true)
        #expect(!pictures.has("http://s.example/1.png", of: "a"))
    }

    @Test func nothingIsFetchedAheadWhereThePhoneSparesData() async throws {
        let sites = Sites()
        let library = try await read(Server(), pictures(sites), isSparing: true)
        _ = try await library.text("a")
        await library.refresh()
        try await Task.sleep(for: .milliseconds(300))
        #expect(sites.asked.isEmpty)
    }

    // MARK: A site's answer

    /// A site that sends its pictures in pieces, with or without saying how long they are.
    private nonisolated final class Site: URLProtocol, @unchecked Sendable {
        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func stopLoading() {}
        override func startLoading() {
            let url = request.url!
            let size = Int(url.lastPathComponent) ?? 0
            let says = url.path().contains("says")
            let response = HTTPURLResponse(
                url: url, statusCode: size == 0 ? 404 : 200, httpVersion: "HTTP/1.1",
                headerFields: says ? ["Content-Length": "\(size)"] : [:])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            for _ in 0..<10 { client?.urlProtocol(self, didLoad: Data(count: size / 10)) }
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    @Test func aPictureIsTakenWholeOrNotAtAll() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Site.self]
        let sites = PictureAsk(configuration, most: 10_000_000)
        func size(_ path: String) async throws -> Int? {
            try await sites.picture(at: URL(string: "https://site.example/\(path)")!)?.count
        }
        let start = ContinuousClock.now
        #expect(try await size("says/10000000") == 10_000_000)
        #expect(try await size("silent/10000000") == 10_000_000)
        #expect(start.duration(to: .now) < .seconds(2), "read a byte at a time")
        #expect(try await size("says/10000010") == nil)
        #expect(try await size("silent/10000010") == nil)
        #expect(try await size("says/0") == nil)
    }
}
