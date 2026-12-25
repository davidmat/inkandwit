import XCTest

/// Walks the app on the demo library and takes a picture of each screen, by day and by night.
@MainActor
final class ScreensTests: XCTestCase {
    private let article = "The bitter lesson, revisited"

    private func open(_ arguments: [String] = [], dark: Bool = false) -> XCUIApplication {
        continueAfterFailure = false
        XCUIDevice.shared.appearance = dark ? .dark : .light
        let app = XCUIApplication()
        app.launchArguments = ["-demo", "YES"] + arguments
        app.launch()
        return app
    }

    private func picture(_ name: String, dark: Bool) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "\(name)-\(dark ? "dark" : "light")"
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func text(_ app: XCUIApplication, _ words: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    /// Presses the article once nothing covers it: a sheet that closes still does for a moment.
    private func openArticle(_ app: XCUIApplication) {
        let button = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", article)).firstMatch
        wait(
            for: [expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: button)],
            timeout: 10)
        button.tap()
    }

    private func walk(dark: Bool) {
        let app = open(dark: dark)
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 20))
        picture("reading", dark: dark)

        app.buttons["Add"].tap()
        XCTAssert(app.textFields["Paste a link"].waitForExistence(timeout: 5))
        picture("add", dark: dark)
        app.buttons["Close"].tap()

        app.buttons["Account"].tap()
        XCTAssert(app.buttons["Sign out"].waitForExistence(timeout: 5))
        picture("account", dark: dark)
        app.buttons["Close"].tap()

        openArticle(app)
        XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 20))
        // The place is restored and the type drawn a moment after the text is there.
        sleep(2)
        picture("reader", dark: dark)

        app.buttons["Details"].tap()
        XCTAssert(app.staticTexts["Summary"].waitForExistence(timeout: 5))
        picture("details", dark: dark)
        app.terminate()

        let search = open(["-place", "search", "-search", "agents"], dark: dark)
        XCTAssert(text(search, "Your note").waitForExistence(timeout: 20))
        picture("search", dark: dark)
        search.terminate()

        let reference = open(["-place", "reference"], dark: dark)
        XCTAssert(reference.cells.firstMatch.waitForExistence(timeout: 20))
        picture("reference", dark: dark)
        reference.terminate()
    }

    func testScreensByDay() { walk(dark: false) }
    func testScreensByNight() { walk(dark: true) }

    func testSignedOut() {
        for dark in [false, true] {
            let app = XCUIApplication()
            XCUIDevice.shared.appearance = dark ? .dark : .light
            app.launch()
            XCTAssert(app.buttons["Sign in"].waitForExistence(timeout: 20))
            picture("signed-out", dark: dark)
            app.terminate()
        }
    }

    func testDoneIsASwipeWithUndo() {
        let app = open(["-place", "reading"])
        let name = "Local-first software: you own your data, in spite of the cloud"
        let rows = app.cells.containing(NSPredicate(format: "label CONTAINS %@", name))
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 20))
        rows.element(boundBy: rows.count - 1).swipeRight()
        let done = app.buttons["Done"]
        if done.waitForExistence(timeout: 3) { done.tap() }
        XCTAssert(text(app, "Marked “\(name)” Done.").waitForExistence(timeout: 5))
        app.buttons["Undo"].tap()
        XCTAssert(rows.firstMatch.waitForExistence(timeout: 5))
    }

    func testASelectionBecomesAHighlight() {
        let app = open()
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 20))
        openArticle(app)
        let words = app.webViews.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", "years of AI research")
        ).firstMatch
        XCTAssert(words.waitForExistence(timeout: 20))
        // The article opens where the demo member stopped, and these words are its first.
        sleep(2)
        for _ in 0..<5 where !words.isHittable { app.webViews.firstMatch.swipeDown() }
        words.press(forDuration: 1.2)
        let note = text(app, "Add note")
        let isOffered = note.waitForExistence(timeout: 5)
        picture("selection", dark: false)
        XCTAssert(isOffered, "the menu over a selection has: \(app.buttons.allElementsBoundByIndex.map(\.label))")
        note.tap()
        XCTAssert(app.buttons["Remove highlight"].waitForExistence(timeout: 5))
        picture("highlight", dark: false)
    }
}
