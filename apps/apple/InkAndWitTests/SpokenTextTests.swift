import Foundation
import Testing

@testable import InkAndWit

/// A text as a voice says it, and which voice that is.
struct SpokenTextTests {
    private let text = SpokenText([
        SpokenPart(start: 0, end: 30, words: String(repeating: "a", count: 30)),
        SpokenPart(start: 31, end: 31, words: "Figure. A tree."),
        SpokenPart(start: 32, end: 100, words: String(repeating: "b", count: 60)),
    ])

    @Test func aPlaceInTheTextIsAParagraph() {
        #expect(text.passage(from: 0) == 0)
        #expect(text.passage(from: 29) == 0)
        #expect(text.passage(from: 30) == 1)
        #expect(text.passage(from: 31) == 1)
        #expect(text.passage(from: 32) == 2)
        #expect(text.passage(from: 99) == 2)
        // Read to its end, it begins again.
        #expect(text.passage(from: 100) == 0)
    }

    @Test func itTakesAboutAsLongAsItsWords() {
        #expect(text.length == 7)
        #expect(text.second(of: 0) == 0)
        #expect(text.second(of: 1) == 2)
        #expect(text.second(of: 2, reached: 30) == 5)
        #expect(text.second(of: 2, reached: 9_000) == 7)
        #expect(text.passage(at: 1.9) == 0)
        #expect(text.passage(at: 2) == 1)
        #expect(text.passage(at: 400) == 2)
        #expect(text.fraction(of: 0) == 0)
        #expect(text.fraction(of: 2) == 0.32)
        #expect(SpokenText([]).length == 0 && SpokenText([]).passage(from: 3) == 0)
    }

    private let voices = [
        Voice(id: "samantha", language: "en-US", quality: 1),
        Voice(id: "ava", language: "en-US", quality: 3),
        Voice(id: "fred", language: "en-US", quality: 1),
        Voice(id: "daniel", language: "en-GB", quality: 1),
        Voice(id: "xander", language: "nl-NL", quality: 1),
        Voice(id: "ellen", language: "nl-BE", quality: 1),
        Voice(id: "claire", language: "nl-NL", quality: 1),
    ]

    private func best(_ language: String, _ preferred: [String] = ["en-GB"]) -> String? {
        Voice.best(for: language, of: voices, preferred: preferred) { $0 == "nl-NL" ? "claire" : nil }?.id
    }

    @Test func aTextIsReadWithAVoiceOfItsLanguage() {
        #expect(best("nl") == "claire", "the one the system takes itself")
        #expect(best("nl", ["en-GB", "nl-BE"]) == "ellen", "of the member's own region")
        #expect(best("nl_BE") == nil || best("nl-BE") == "ellen")
        #expect(best("en") == "daniel")
        #expect(best("en-US") == "ava", "the best there is")
        #expect(best("en", ["da-DK"]) == "ava")
        #expect(best("da") == nil)
    }

    @Test func theFirstPictureStandsForTheText() {
        let content = Data(
            """
            {"blocks":[{"type":"paragraph","content":[]},
            {"type":"image","src":"data:image/svg+xml,x","alt":""},
            {"type":"image","src":"https://a.example/1.png","alt":""}]}
            """.utf8)
        #expect(firstPicture(in: content) == "https://a.example/1.png")
        #expect(firstPicture(in: Data(#"{"blocks":[]}"#.utf8)) == nil)
    }
}
