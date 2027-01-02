import XCTest

/// The App Store's pictures (scripts/store-demo.ts, `screenshots/store/`), drawn on the two sizes of
/// iPhone and the one of iPad that Apple asks for.
final class StoreTests: XCTestCase {
    @MainActor
    func testStorePictures() {
        continueAfterFailure = false
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        if isPad { XCUIDevice.shared.orientation = .portrait }
        // What it opens, what must be on it first, and the picture's name.
        for (arguments, words, name) in [
            ([], "Up next", "reading"),
            (["-item", "a1"], "", "article"),
            (["-place", "periodicals"], "Forty limes and an old ledger", "feeds"),
            (["-place", "librarian", "-librarian", "bulletin"], "worth more every year", "bulletin"),
            (["-place", "librarian", "-librarian", "encyclopedia"], "Street trees", "page"),
            (["-more", "card"], "Membership card of", "card"),
        ] as [([String], String, String)] {
            // There the article has the list beside it, which is the same picture with more in it.
            if isPad, name == "reading" { continue }
            let opens = name == "page"
            let app = XCUIApplication()
            app.wakesInTheMorning()
            app.launchArguments =
                ["-AppleLanguages", "(en)", "-demo", "YES", "-store", "YES", "-still", "YES"] + arguments
            // Opened by a press, its row has the frame a keyboard moves, and a simulator has a keyboard.
            if isPad, name == "feeds" { app.launchArguments += ["-entry", "en1"] }
            // The sheet does not fill an iPad, and lies over a text there.
            if isPad, name == "card" { app.launchArguments += ["-item", "a1"] }
            app.launch()
            if !words.isEmpty {
                let found = app.descendants(matching: .any)
                    .matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
                XCTAssert(found.waitForExistence(timeout: 60), "\(name) shows nothing")
                if opens { found.tap() }
            }
            if words.isEmpty || opens || isPad && name == "feeds" {
                let text = app.webViews.firstMatch.staticTexts.firstMatch
                XCTAssert(text.waitForExistence(timeout: 60), "\(name) shows nothing")
            }
            sleep(3)
            let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            shot.name = "store-" + name
            shot.lifetime = .keepAlways
            add(shot)
            app.terminate()
        }
    }
}
