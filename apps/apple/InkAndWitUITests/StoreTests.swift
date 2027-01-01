import XCTest

/// The App Store's pictures (scripts/store-demo.ts, `screenshots/store/`), drawn on the two sizes of
/// iPhone Apple asks for. The same walk on an iPad shows that the app works there, in the iPhone's
/// window.
final class StoreTests: XCTestCase {
    @MainActor
    func testStorePictures() {
        continueAfterFailure = false
        // What it opens, what must be on it first, and the picture's name.
        for (arguments, words, name) in [
            ([], "Up next", "reading"),
            (["-item", "a1"], "", "article"),
            (["-place", "periodicals"], "Forty limes and an old ledger", "feeds"),
            (["-place", "librarian", "-librarian", "bulletin"], "worth more every year", "bulletin"),
            (["-place", "librarian", "-librarian", "encyclopedia"], "Street trees", "page"),
            (["-more", "card"], "Membership card of", "card"),
        ] as [([String], String, String)] {
            let app = XCUIApplication()
            app.launchArguments = ["-demo", "YES", "-store", "YES", "-still", "YES"] + arguments
            app.launch()
            if !words.isEmpty {
                let found = app.descendants(matching: .any)
                    .matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
                XCTAssert(found.waitForExistence(timeout: 60), "\(name) shows nothing")
                if name == "page" { found.tap() }
            }
            if words.isEmpty || name == "page" {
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
