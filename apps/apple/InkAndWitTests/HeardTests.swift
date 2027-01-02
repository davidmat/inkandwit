import Foundation
import Testing

@testable import InkAndWit

/// What the API says in English, in the language of the app (decision 1923).
struct HeardTests {
    private let german = Heard(words: [
        "Noted": "Zur Kenntnis genommen",
        "Saved “{url}”": "„{url}“ gespeichert",
        "Moved “{itemLabel}” to Deleted": "„{itemLabel}“ nach Gelöscht verschoben",
        "Added “{itemLabel}” to Collection “{name}”": "„{itemLabel}“ zur Sammlung „{name}“ hinzugefügt",
        "{a} {b}": "nothing",
    ])

    @Test func aSentenceIsSaidAsItIsKnown() {
        #expect(german.said("Noted") == "Zur Kenntnis genommen")
        #expect(german.said("Something new") == "Something new")
        #expect(Heard(words: [:]).said("Noted") == "Noted")
    }

    @Test func whatDiffersIsPutWhereTheLanguageHasIt() {
        #expect(german.said("Saved “A tree”") == "„A tree“ gespeichert")
        #expect(german.said("Moved “A” to Deleted") == "„A“ nach Gelöscht verschoben")
        #expect(
            german.said("Added “A tree” to Collection “{name} $1”")
                == "„A tree“ zur Sammlung „{name} $1“ hinzugefügt")
    }

    @Test func aNumberTakesTheFormOfTheLanguage() {
        let split = "Split “{title}” into {parts} pages"
        let polish = Heard(
            words: [
                split: "Podzielono „{title}” na {parts} strony", split + "@": "parts",
                split + "@few": "Podzielono „{title}” na {parts} strony",
                split + "@many": "Podzielono „{title}” na {parts} stron",
            ], pluralForm: { $0 < 5 ? "few" : "many" })
        #expect(polish.said("Split “A 1” into 3 pages") == "Podzielono „A 1” na 3 strony")
        #expect(polish.said("Split “A 1” into 7 pages") == "Podzielono „A 1” na 7 stron")
        #expect(polish.said("Split “A 1” into some pages") == "Podzielono „A 1” na some strony")
    }

    @Test func aHalfOfASentenceIsNone() {
        #expect(german.said("Saved “”") == "Saved “”")
        #expect(german.said("Moved “A” to Deletedness") == "Moved “A” to Deletedness")
    }
}
