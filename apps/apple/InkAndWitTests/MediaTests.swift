import Foundation
import PDFKit
import Testing
import UIKit

@testable import InkAndWit

/// The pages of PDFs, what plays, and captures.
struct MediaTests {
    // MARK: Pages

    /// A page of 200 by 300 points with a black square of 50 in its top left corner.
    private func paper(turned: Int = 0) throws -> Data {
        let bounds = CGRect(x: 0, y: 0, width: 200, height: 300)
        let data = UIGraphicsPDFRenderer(bounds: bounds).pdfData { context in
            context.beginPage()
            UIColor.black.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 50, height: 50))
        }
        let document = try #require(PDFDocument(data: data))
        document.page(at: 0)?.rotation = turned
        return try #require(document.dataRepresentation())
    }

    /// How light a picture is at a point, from 0 to 255.
    private func light(_ picture: CGImage, _ x: Int, _ y: Int) -> Int {
        var pixel = [UInt8](repeating: 0, count: 4)
        pixel.withUnsafeMutableBytes { bytes in
            let context = CGContext(
                data: bytes.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
            // The context counts from the bottom, the picture from the top.
            context?.draw(
                picture,
                in: CGRect(
                    x: -x, y: y - picture.height + 1, width: picture.width, height: picture.height))
        }
        return Int(pixel[0])
    }

    @Test func aPageIsDrawnUprightAsWideAsAskedAndOnWhite() async throws {
        let pages = try #require(PDFPages(try paper()))
        let data = try #require(await pages.picture(of: 0, width: 400))
        let picture = try #require(UIImage(data: data)?.cgImage)
        #expect(picture.width == 400 && picture.height == 600)
        #expect(light(picture, 40, 40) < 40)
        #expect(light(picture, 360, 40) > 215)
        #expect(light(picture, 40, 560) > 215)
        #expect(await pages.picture(of: 1, width: 400) == nil)
        #expect(await pages.picture(of: -1, width: 400) == nil)
    }

    @Test func aTurnedPageIsDrawnTheWayItSays() async throws {
        let pages = try #require(PDFPages(try paper(turned: 90)))
        let data = try #require(await pages.picture(of: 0, width: 600))
        let picture = try #require(UIImage(data: data)?.cgImage)
        #expect(picture.width == 600 && picture.height == 400)
        // Turned to the right, the top left corner is at the top right.
        #expect(light(picture, 560, 40) < 40)
        #expect(light(picture, 40, 40) > 215)
    }

    @Test func aPartOfAnEnlargedPageIsDrawnAloneAndInItsPlace() async throws {
        let pages = try #require(PDFPages(try paper()))
        // The page would be 4,000 wide: only its second eighth, with the square's right edge in it.
        let part = CGRect(x: 0.125, y: 0, width: 0.25, height: 0.25)
        let data = try #require(await pages.picture(of: 0, width: 4_000, part: part))
        let picture = try #require(UIImage(data: data)?.cgImage)
        #expect(picture.width == 1_000 && picture.height == 1_500)
        #expect(light(picture, 480, 900) < 40)
        #expect(light(picture, 520, 900) > 215)
        #expect(light(picture, 480, 1_020) > 215)
        // However far it is enlarged, it has an end.
        let huge = try #require(await pages.picture(of: 0, width: 90_000, part: part))
        #expect(try #require(UIImage(data: huge)?.cgImage).height <= 4_600)
        #expect(
            await pages.picture(of: 0, width: 400, part: CGRect(x: 2, y: 2, width: 1, height: 1)) == nil)
    }

    @Test func whatIsNoPDFHasNoPages() throws {
        #expect(PDFPages(Data("no".utf8)) == nil)
    }

    // MARK: Files

    private func file(_ size: Int) throws -> URL {
        let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try Data(count: size).write(to: file)
        return file
    }

    @Test func thePDFsOpenedLongestAgoMakeRoomForTheNewest() throws {
        let files = Files.temporary(room: 250)
        for id in ["a", "b"] {
            _ = try files.keep(file(100), layout: Data("{}".utf8), of: id, version: 1)
            Thread.sleep(forTimeInterval: 0.05)
        }
        // Opened again, it is no longer the one that goes first.
        #expect(files.pdf("a", version: 1) != nil)
        Thread.sleep(forTimeInterval: 0.05)
        _ = try files.keep(file(100), layout: Data("{}".utf8), of: "c", version: 1)
        #expect(files.pdf("a", version: 1) != nil)
        #expect(files.pdf("b", version: 1) == nil)
        #expect(files.pdf("c", version: 1) != nil)
        // The text was read again: the places in the old one are of another text.
        #expect(files.pdf("c", version: 2) == nil)
        files.only { $0 == "c" }
        #expect(files.pdf("a", version: 1) == nil)
        files.clear()
        #expect(files.pdf("c", version: 1) == nil)
    }

    @Test func aPDFIsKeptForTheNextTimeUntilSigningOut() async throws {
        let server = Server()
        server.save("a")
        let files = Files.temporary()
        let library = server.library(files: files)
        await library.sync()
        _ = try await library.text("a")
        let first = try await library.pdf("a")
        #expect(first.file == Data("a PDF".utf8))
        server.isAway = true
        let again = try await library.pdf("a")
        #expect(again.file == first.file)
        let version = try #require(library.kept.heldVersion("a"))
        library.leave(withChanges: true)
        #expect(files.pdf("a", version: version) == nil)
        #expect(again.file == Data("a PDF".utf8), "what is open can be read to its end")
    }

    // MARK: What plays

    /// Google hears of a video when it is played, as the privacy policy says, and not before.
    @Test func aVideoOfYouTubeIsAskedForWhenItIsPlayed() {
        let player = Player(.youtube("x"), title: "", artist: "", from: 30)
        #expect(player.tube == nil)
        player.go(to: 90)
        player.pause()
        #expect(player.tube == nil && player.at == 90)
        player.play()
        #expect(player.tube != nil)
        player.stop()
    }

    @Test func theSessionGoesOnlyToTheItemsOwnFile() throws {
        let api = Server().library().api
        let own = try #require(URL(string: "https://api.example/items/a/file"))
        let request = try #require(api.ownFile(own, of: "a"))
        #expect(request.value(forHTTPHeaderField: "Authorization")?.contains("app.secret") == true)
        #expect(api.ownFile(own, of: "b") == nil)
        for other in ["https://elsewhere.example/items/a/file", "https://api.example/items/a/file?x=1"] {
            let address = try #require(URL(string: other))
            #expect(api.ownFile(address, of: "a") == nil)
        }
    }

    @Test func aPlayerIsMadeOfWhatTheAPISays() {
        #expect(Player.What(ItemPlayer(kind: "youtube", videoId: "x", src: nil)) == .youtube("x"))
        let url = URL(string: "https://a.example/1.mp3")!
        #expect(
            Player.What(ItemPlayer(kind: "audio", videoId: nil, src: url.absoluteString))
                == .audio(url))
        #expect(Player.What(ItemPlayer(kind: "hologram", videoId: nil, src: "x")) == nil)
        #expect(Player.What(ItemPlayer(kind: "youtube", videoId: nil, src: nil)) == nil)
        #expect(OwnFile.length("bytes 0-1/500") == 500)
        #expect(OwnFile.length("bytes 0-1/*") == nil)
        #expect(clock(187) == "3:07")
        #expect(clock(3729) == "1:02:09")
        #expect(clock(.nan) == "0:00")
    }

    // MARK: A voice

    private final class Silent: Speaker {
        var onWord: (Int, Int) -> Void = { _, _ in }
        var onEnd: (Int) -> Void = { _ in }
        var said: [(words: String, number: Int)] = []
        var stops = 0

        func say(_ words: String, number: Int, voice: String, speed: Double) {
            said.append((words, number))
        }
        func stop() {
            said = []
            stops += 1
        }
    }

    private let spokenText = SpokenText([
        SpokenPart(start: 0, end: 20, words: "The first paragraph."),
        SpokenPart(start: 21, end: 42, words: "The second paragraph."),
        SpokenPart(start: 43, end: 60, words: "And the last one."),
    ])

    @Test func aVoiceReadsOnAndKeepsItsParagraph() {
        let voice = Silent()
        var places: [Int] = []
        var ends: [Double] = []
        let spoken = Spoken(
            spokenText, from: 21, voice: "x", title: "", artist: "", speaker: voice,
            onPlace: { offset, fraction in
                places.append(offset)
                ends.append(fraction)
            })
        spoken.play()
        // The next one is given too, so the voice never falls silent between them.
        #expect(voice.said.map(\.words) == ["The second paragraph.", "And the last one."])
        voice.onWord(voice.said[0].number, 11)
        spoken.pause()
        #expect(!spoken.isPlaying && voice.said.isEmpty)
        // It goes on at the word it stopped at.
        spoken.play()
        #expect(voice.said.first?.words == "paragraph.")
        let old = voice.said[0].number
        voice.onEnd(old)
        #expect(spoken.index == 2 && places.last == 43)
        // What was said before tells nothing of what is said now.
        voice.onEnd(old)
        #expect(spoken.index == 2)
        voice.onEnd(voice.said[1].number)
        #expect(!spoken.isPlaying && spoken.index == 0)
        #expect(places.last == 60 && ends.last == 1)
        spoken.stop()
    }

    @Test func aVoiceGoesBackAndOnByAParagraph() {
        let voice = Silent()
        let spoken = Spoken(
            spokenText, from: 0, voice: "x", title: "", artist: "", speaker: voice,
            onPlace: { _, _ in })
        spoken.back()
        #expect(spoken.index == 0 && voice.said.isEmpty)
        spoken.play()
        spoken.on()
        #expect(voice.said.first?.words == "The second paragraph.")
        spoken.back()
        #expect(spoken.index == 0)
        spoken.on()
        spoken.on()
        spoken.on()
        #expect(spoken.index == 2 && voice.said.count == 1)
        spoken.stop()
    }

    @Test func theRateOfAVoiceGrowsWithTheSpeed() {
        let rates = Player.speeds.map(SystemSpeaker.rate)
        #expect(rates == rates.sorted() && Set(rates).count == rates.count)
        #expect(SystemSpeaker.rate(1) == 0.5)
    }

    @Test func whatBeginsEndsTheVoiceThatIsListenedTo() throws {
        let server = Server()
        server.save("a")
        let app = AppModel(
            api: API(base: URL(string: "https://api.example")!, transport: server),
            store: SessionStore(service: "listening"), demo: true, kept: Kept.inMemory(),
            files: .temporary())
        let voice = Silent()
        let spoken = Spoken(
            spokenText, from: 0, voice: "x", title: "", artist: "", speaker: voice,
            onPlace: { _, _ in })
        spoken.play()
        app.listen(to: spoken, of: try #require(server.items["a"]))
        #expect(app.takeBack("b") == nil)
        app.endListening(another: true)
        #expect(!spoken.isPlaying && app.listening == nil)
    }

    // MARK: Places

    @Test func onlyTheLastPlaceOfEachIsSent() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        await library.sync()
        server.isAway = true
        let model = ItemModel(id: "a", library: library)
        model.keepsPlace(10, 100)
        model.keepsPlace(50, 100)
        model.heard("https://x.example/1.mp3", 700, of: 3_600)
        model.heard("https://x.example/1.mp3", 900, of: 3_600)
        // Of a short one no place is kept.
        model.heard("https://x.example/2.mp3", 30, of: 60)
        await library.sync()
        #expect(library.kept.item("a")?.mediaPosition == 50)
        #expect(library.kept.item("a")?.progress == .inProgress)
        #expect(library.kept.item("a")?.mediaPlaces.map(\.at) == [900])
        server.isAway = false
        await library.sync()
        #expect(server.changes.map(\.path) == ["/items/a/progress", "/items/a/media/place"])
        #expect(server.changes[0].body["position"] as? Double == 50)
        #expect(server.changes[0].body["fraction"] as? Double == 0.5)
        #expect(server.changes[1].body["duration"] as? Double == 3_600)
        // Played to its end, it starts over.
        model.heard("https://x.example/1.mp3", 3_599.5, of: 3_600)
        #expect(library.kept.item("a")?.mediaPlaces.isEmpty == true)
    }

    @Test func aPDFKeepsItsPageAndAVideoKeepsNoPlaceInItsText() async throws {
        let server = Server()
        server.save("a")
        server.save("v")
        server.items["v"]?.type = .video
        let library = server.library()
        await library.sync()
        for (id, page) in [("a", 3), ("v", nil)] as [(String, Int?)] {
            let model = ItemModel(id: id, library: library)
            model.read()
            model.place(.init(offset: 40, fraction: 0.5, page: page, isSettled: true))
        }
        await library.sync()
        #expect(server.items["a"]?.page == 3)
        #expect(server.changes.map(\.path) == ["/items/a/progress"])
    }

    // MARK: Captures

    private let region = NewCapture(
        kind: .pdfRegion, rect: PageRect(page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.2),
        image: .init(mediaType: "image/png", data: Data("picture".utf8).base64EncodedString()))

    @Test func aCaptureMadeOfflineTakesANoteAndIsSentLater() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        await library.sync()
        server.isAway = true
        let model = ItemModel(id: "a", library: library)
        let made = try model.add(region)
        try model.write("Look at this", on: made)
        await library.sync()
        #expect(model.shown.first?.rects?.count == 1)
        // Its picture is the phone's own until then.
        #expect(await library.picture(of: made) == Data("picture".utf8))
        server.isAway = false
        await library.sync()
        #expect(server.changes.map(\.path) == ["/items/a/captures", "/notes"])
        let sent = server.changes[0].body
        #expect(sent["kind"] as? String == "pdf_region")
        #expect((sent["image"] as? [String: String])?["mediaType"] == "image/png")
        #expect(sent["alt"] == nil && sent["at"] == nil && sent["src"] == nil)
        #expect(server.notes.values.map(\.targetId) == Array(server.highlights.keys))
        model.read()
        #expect(model.highlights.count == 1)
    }

    @Test func aCaptureThereIsNoRoomForIsSaidAndHoldsNothingUp() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        await library.sync()
        server.instead = { asked in
            asked.path.hasSuffix("/captures") ? (#"{"error":"Your library is full."}"#, 403) : nil
        }
        let model = ItemModel(id: "a", library: library)
        _ = try model.add(region)
        try library.make(.move(item: "a", shelf: .done))
        await library.sync()
        model.read()
        #expect(model.highlights.isEmpty)
        #expect(server.items["a"]?.shelf == .done)
    }
}
