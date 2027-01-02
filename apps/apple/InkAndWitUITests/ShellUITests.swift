import XCTest

/// Where the app opens, what leads into it, and its notice over the bars (decisions 1400 to 1404).
@MainActor
final class ShellUITests: XCTestCase {
    private let article = "The bitter lesson, revisited"

    private func open(_ arguments: [String] = []) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.wakesInTheMorning()
        app.launchArguments =
            ["-AppleLanguages", "(en)", "-demo", "YES", "-night", "NO", "-still", "YES"] + arguments
        app.launch()
        return app
    }

    private func text(_ app: XCUIApplication, _ words: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    private func picture(_ name: String, dark: Bool = false) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "\(name)-\(dark ? "dark" : "light")"
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func row(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        let rows = app.cells.containing(NSPredicate(format: "label CONTAINS %@", name))
        _ = rows.firstMatch.waitForExistence(timeout: 60)
        return rows.element(boundBy: max(0, rows.count - 1))
    }

    /// Archives the first row of Reference, and says what its notice stands on.
    private func archive(_ app: XCUIApplication) -> XCUIElement {
        let first = app.cells.firstMatch
        XCTAssert(first.waitForExistence(timeout: 60))
        first.swipeLeft()
        let move = app.buttons["Archive"].firstMatch
        if move.waitForExistence(timeout: 5) { move.tap() }
        let undo = app.buttons["Undo"].firstMatch
        XCTAssert(undo.waitForExistence(timeout: 15))
        sleep(1)
        return undo
    }

    // MARK: Outside the app

    /// What the control does once it opened the app: a test can neither press it nor answer the
    /// question iOS asks before it gives what was copied.
    func testTheCopiedLinkIsSaved() {
        let app = open(["-copied", "Read this: https://example.com/copied"])
        XCTAssert(text(app, "Saved to Reading.").waitForExistence(timeout: 60))
        app.terminate()
        let empty = open(["-copied", "nothing of the kind"])
        XCTAssert(text(empty, "There is no link to save.").waitForExistence(timeout: 60))
    }

    func testTheWidgetsAsTheyAreDrawn() {
        for dark in [false, true] {
            let app = open(["-widgets", "YES", "-night", dark ? "YES" : "NO"])
            XCTAssert(text(app, "Bulletin").waitForExistence(timeout: 60))
            sleep(1)
            picture("widgets", dark: dark)
            app.terminate()
        }
        let large = open([
            "-widgets", "YES", "-UIPreferredContentSizeCategoryName",
            "UICTContentSizeCategoryAccessibilityL",
        ])
        XCTAssert(text(large, "Bulletin").waitForExistence(timeout: 60))
        sleep(1)
        picture("large-widgets")
    }

    // MARK: Opened again

    func testItOpensWhereItWasAfterIOSEndedIt() {
        let first = open(["-stays", "new"])
        XCTAssert(first.staticTexts["Up next"].waitForExistence(timeout: 60))
        let button = first.buttons.matching(NSPredicate(format: "label CONTAINS %@", article))
            .firstMatch
        XCTAssert(button.waitForExistence(timeout: 15))
        button.tap()
        XCTAssert(first.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
        XCUIDevice.shared.press(.home)
        sleep(3)
        first.terminate()

        let second = open(["-stays", "YES"])
        XCTAssert(
            second.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60), "the text is not open")
        XCTAssertFalse(second.tabBars.firstMatch.exists)
        second.navigationBars.buttons.firstMatch.tap()
        XCTAssert(second.staticTexts["Up next"].waitForExistence(timeout: 15), "the way back is gone")
        second.terminate()

        // Ended while it was open, as by a fault, it opens at the start.
        let third = open(["-stays", "YES"])
        XCTAssert(third.staticTexts["Up next"].waitForExistence(timeout: 60))
    }

    // MARK: Led into it

    func testALinkOpensWhatItIsAbout() {
        let web = "https://members.stage.inkandwit.app"
        let page = open(["-link", "\(web)/encyclopedia/pg1"])
        XCTAssert(page.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
        page.navigationBars.buttons.firstMatch.tap()
        XCTAssert(page.staticTexts["Recent changes"].waitForExistence(timeout: 30))
        page.terminate()

        let other = open(["-link", "\(web)/items/nobodys"])
        XCTAssert(text(other, "This is not in your library.").waitForExistence(timeout: 60))
        other.terminate()

        let collection = open(["-link", "\(web)/collections/c1"])
        XCTAssert(text(collection, "4 items").waitForExistence(timeout: 60))
    }

    func testAQuestionFromAShortcutIsAskedInChat() {
        let app = open(["-question", "Which trees?"])
        XCTAssert(text(app, "You said: Which trees?").waitForExistence(timeout: 60))
        XCTAssert(text(app, "Both say to keep a log.").waitForExistence(timeout: 30))
    }

    // MARK: The notice

    func testAShakeOffersToUndo() {
        let app = open(["-place", "reference"])
        _ = archive(app)
        // Once the notice is gone, the system still offers it.
        XCTAssert(app.buttons["Undo"].waitForNonExistence(timeout: 15))
        CFNotificationCenterPostNotification(
            CFNotificationCenterGetDarwinNotifyCenter(),
            CFNotificationName("com.apple.UIKit.SimulatorShake" as CFString), nil, nil, true)
        XCTAssert(text(app, "Undo Archive").waitForExistence(timeout: 15), "a shake offers nothing")
        picture("shake")
        app.alerts.buttons["Undo"].tap()
        XCTAssert(app.alerts.firstMatch.waitForNonExistence(timeout: 15))
    }

    func testTheNoticeStandsClearOfTheBars() {
        for (name, arguments) in [
            ("usual", [String]()),
            ("large", ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]),
        ] {
            // The notice stays until it is used: a slow Mac takes longer to measure it than it is shown.
            let app = open(["-place", "reference", "-voiceover", "YES"] + arguments)
            for side in [UIDeviceOrientation.portrait, .landscapeLeft] {
                XCUIDevice.shared.orientation = side
                sleep(2)
                let undo = archive(app)
                let bar = app.tabBars.firstMatch.frame
                XCTAssertLessThanOrEqual(undo.frame.maxY, bar.minY + 1, "\(name) \(side.rawValue)")
                // Nor does it float far over it.
                XCTAssertGreaterThan(undo.frame.maxY, bar.minY - 60, "\(name) \(side.rawValue)")
                picture("notice-\(name)-\(side == .portrait ? "upright" : "wide")")
                undo.tap()
                XCTAssert(undo.waitForNonExistence(timeout: 15))
            }
            XCUIDevice.shared.orientation = .portrait
            app.terminate()
        }
    }

    func testTheNoticeStandsOverTheListeningBar() {
        let app = open(["-item", "rec1"])
        let line = text(app, "When the second colour")
        XCTAssert(line.waitForExistence(timeout: 60))
        sleep(2)
        line.tap()
        XCTAssert(app.buttons["Pause"].waitForExistence(timeout: 30))
        app.navigationBars.buttons.firstMatch.tap()
        let stop = app.buttons["Stop listening"]
        XCTAssert(stop.waitForExistence(timeout: 15))
        app.tabBars.buttons["Reference"].tap()
        let undo = archive(app)
        XCTAssertLessThanOrEqual(undo.frame.maxY, stop.frame.minY + 1)
        picture("notice-listening")
    }

    func testTheNoticeStandsOverAReadersBar() {
        let app = open(["-item", "a1"])
        XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
        let move = app.buttons["Archive"].firstMatch
        XCTAssert(move.waitForExistence(timeout: 15))
        let bar = move.frame
        // Kept as reference, the text stays open.
        let keep = app.buttons["Keep as reference"].firstMatch
        XCTAssert(keep.waitForExistence(timeout: 15))
        keep.tap()
        let undo = app.buttons["Undo"].firstMatch
        XCTAssert(undo.waitForExistence(timeout: 15))
        sleep(1)
        XCTAssertLessThanOrEqual(undo.frame.maxY, bar.minY + 1)
        picture("notice-reader")
    }
}
