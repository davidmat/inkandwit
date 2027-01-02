import XCTest

/// The app on an iPad: its whole screen, both ways up and in a narrow window, two columns, the sidebar
/// and the keys (decisions 1570 to 1574). On an iPhone there is nothing to test here.
@MainActor
final class PadTests: XCTestCase {
    /// Each main screen, how it is opened, and words that say it is there.
    private static let screens: [(name: String, arguments: [String], words: String)] = [
        ("reading", [], "Up next"),
        ("reader", ["-item", "a1"], "Seventy years"),
        ("reference", ["-place", "reference"], "Reference"),
        ("feeds", ["-place", "periodicals"], "Prompt injection"),
        ("bulletin", ["-place", "librarian", "-librarian", "bulletin"], "Two of your sources"),
        ("chat", ["-place", "librarian", "-librarian", "chat"], "small, replaceable tools"),
        ("encyclopedia", ["-place", "librarian", "-librarian", "encyclopedia"], "Recent changes"),
        ("search", ["-place", "search", "-search", "agents"], "Your note"),
        ("collections", ["-place", "collections"], "Collections"),
        ("desk", ["-place", "desk"], "Why now"),
        ("deleted", ["-place", "deleted"], "Deleted"),
        ("account", ["-more", "card"], "Membership card of"),
    ]

    override func setUp() async throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "an iPad's tests")
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
    }

    private func open(_ arguments: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.wakesInTheMorning()
        app.launchArguments =
            ["-AppleLanguages", "(en)", "-demo", "YES", "-night", "NO", "-still", "YES"] + arguments
        app.launch()
        return app
    }

    private func words(_ words: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    private func picture(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func row(_ name: String, in app: XCUIApplication) -> XCUIElement {
        app.cells.containing(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
    }

    func testScreensFillTheScreenBothWaysUp() {
        continueAfterFailure = true
        executionTimeAllowance = 1500
        for screen in Self.screens {
            let app = open(screen.arguments)
            XCTAssert(
                words(screen.words, in: app).waitForExistence(timeout: 60), "\(screen.name) shows nothing")
            sleep(2)
            let high = app.windows.firstMatch.frame
            XCTAssertGreaterThan(high.width, 700, "\(screen.name) has an iPhone's window")
            picture("pad-\(screen.name)")
            XCUIDevice.shared.orientation = .landscapeLeft
            sleep(3)
            XCTAssert(words(screen.words, in: app).exists, "\(screen.name) is empty once turned")
            XCTAssertEqual(app.windows.firstMatch.frame.width, high.height, accuracy: 1, screen.name)
            picture("pad-\(screen.name)-wide")
            app.terminate()
            XCUIDevice.shared.orientation = .portrait
        }
    }

    func testScreensInANarrowWindow() {
        continueAfterFailure = true
        executionTimeAllowance = 1500
        for screen in Self.screens {
            let app = open(screen.arguments + ["-narrow", "YES"])
            XCTAssert(
                words(screen.words, in: app).waitForExistence(timeout: 60), "\(screen.name) shows nothing")
            sleep(2)
            picture("pad-\(screen.name)-narrow")
            app.terminate()
        }
    }

    /// A place with the window to itself has one name, in line with what stands under it.
    func testTheNameOfAPlaceStandsOverItsRows() {
        continueAfterFailure = true
        for (place, name) in [
            ("bulletin", "Librarian"), ("collections", "Collections"), ("desk", "Writing desk"),
            ("search", "Search"),
        ] {
            let at = place == "bulletin" ? ["-place", "librarian", "-librarian", place] : ["-place", place]
            let app = open(at + ["-search", "agents"])
            // The board has cards, which are no cells.
            let row = place == "bulletin" ? app.otherElements["Recall"].firstMatch : app.cells.firstMatch
            XCTAssert(row.waitForExistence(timeout: 60), "\(place) shows nothing")
            sleep(1)
            // The sidebar names it too, in smaller words.
            func titles() -> [XCUIElement] {
                app.staticTexts.matching(NSPredicate(format: "label == %@", name))
                    .allElementsBoundByIndex.filter { $0.frame.height > 28 }
            }
            XCTAssertEqual(titles().count, 1, "\(place) has not one title")
            if let title = titles().first {
                XCTAssertEqual(title.frame.minX, row.frame.minX, accuracy: 24, place)
            }
            // Held wide, the sidebar is open and the bar has room for a title of its own.
            XCUIDevice.shared.orientation = .landscapeLeft
            sleep(3)
            XCTAssertEqual(titles().count, 1, "\(place) has not one title once turned")
            app.terminate()
            XCUIDevice.shared.orientation = .portrait
        }
    }

    // MARK: Two columns

    private let first = "The bitter lesson, revisited"

    private func isOpen(_ app: XCUIApplication) -> Bool {
        app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 30)
    }

    func testATextOpensBesideItsList() {
        let app = open(["-place", "reference"])
        XCTAssert(words("Choose something to read", in: app).waitForExistence(timeout: 60))
        let rows = app.cells
        let names = (0..<2).map { rows.element(boundBy: $0) }
        names[0].tap()
        XCTAssert(isOpen(app), "nothing opened beside the list")
        XCTAssert(names[0].isHittable, "the list is gone")
        XCTAssert(names[0].isSelected, "the list does not say which text is open")
        names[1].tap()
        sleep(2)
        XCTAssert(names[1].isSelected)
        XCTAssertFalse(names[0].isSelected)
        XCTAssert(app.webViews.firstMatch.exists)
    }

    func testInANarrowWindowATextLiesOverItsList() {
        let app = open(["-place", "reference", "-narrow", "YES"])
        let row = app.cells.firstMatch
        XCTAssert(row.waitForExistence(timeout: 60))
        row.tap()
        XCTAssert(isOpen(app))
        XCTAssertFalse(app.cells.firstMatch.isHittable, "the list is beside the text")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssert(app.cells.firstMatch.waitForExistence(timeout: 15))
        sleep(1)
        XCTAssert(app.cells.firstMatch.isHittable, "there is no way back to the list")
        // And opened again, it is there again.
        app.cells.firstMatch.tap()
        XCTAssert(isOpen(app))
    }

    func testDetailsOpenBesideTheirButton() {
        let app = open(["-item", "a1"])
        XCTAssert(isOpen(app))
        app.buttons["Details"].firstMatch.tap()
        XCTAssert(words("Key points", in: app).waitForExistence(timeout: 15))
        XCTAssert(app.popovers.firstMatch.exists, "the details cover the text")
        sleep(1)
        picture("pad-details")
    }

    // MARK: Keys

    func testAKeyboardReachesTheListAndTheReader() {
        let app = open(["-place", "reference"])
        XCTAssert(app.cells.firstMatch.waitForExistence(timeout: 60))
        let count = app.cells.count
        // In a test the first key with Command after a launch can come without it (docs/apple-app.md):
        // this one leads where the app is already.
        app.typeKey("2", modifierFlags: .command)
        app.cells.firstMatch.tap()
        XCTAssert(isOpen(app))
        // The next text of the list, which the list then marks.
        app.typeKey("j", modifierFlags: [])
        XCTAssert(
            app.cells.element(boundBy: 1).wait(for: \.isSelected, toEqual: true, timeout: 15),
            "j did not go to the next text")
        // A key pressed while a text is still coming in can be lost in a test (#1191).
        sleep(2)
        app.typeKey(.upArrow, modifierFlags: [.command, .option])
        XCTAssert(app.cells.element(boundBy: 0).wait(for: \.isSelected, toEqual: true, timeout: 15))
        // The text it went back to is still coming in.
        sleep(2)
        app.typeKey("i", modifierFlags: .command)
        XCTAssert(words("Key points", in: app).waitForExistence(timeout: 15), "⌘I shows no details")
        app.typeKey("i", modifierFlags: .command)
        XCTAssert(words("Key points", in: app).waitForNonExistence(timeout: 15), "⌘I does not close them")
        app.typeKey("a", modifierFlags: [.command, .control])
        let undo = app.buttons["Undo"].firstMatch
        XCTAssert(undo.waitForExistence(timeout: 15), "⌃⌘A archives nothing")
        XCTAssertEqual(app.cells.count, count - 1)
        app.typeKey("z", modifierFlags: [])
        XCTAssert(undo.waitForNonExistence(timeout: 15), "z undoes nothing")
        // The notice goes first, and the row comes back after it.
        XCTAssert(app.cells.element(boundBy: count - 1).waitForExistence(timeout: 15))
        XCTAssertEqual(app.cells.count, count)
    }

    func testKeysLeadToEachPlace() {
        let app = open()
        XCTAssert(words("Up next", in: app).waitForExistence(timeout: 60))
        // The first key after a launch is lost in a test when nothing was pressed yet (docs/apple-app.md).
        app.typeKey("1", modifierFlags: .command)
        app.typeKey("3", modifierFlags: .command)
        XCTAssert(words("Prompt injection", in: app).waitForExistence(timeout: 15), "⌘3 is not Feeds")
        app.typeKey("6", modifierFlags: .command)
        XCTAssert(words("Why now", in: app).waitForExistence(timeout: 15), "⌘6 is not the Writing desk")
        app.typeKey(",", modifierFlags: .command)
        XCTAssert(words("Membership card of", in: app).waitForExistence(timeout: 15), "⌘, is not the account")
        // Not with Escape: a sheet does not hear it in a test (#1191).
        app.buttons["Close"].firstMatch.tap()
        XCTAssert(words("Membership card of", in: app).waitForNonExistence(timeout: 15))
        app.typeKey("n", modifierFlags: [])
        XCTAssert(app.navigationBars["Add"].waitForExistence(timeout: 15), "n does not add")
        app.navigationBars["Add"].buttons["Close"].tap()
        XCTAssert(app.navigationBars["Add"].waitForNonExistence(timeout: 15))
        app.typeKey("/", modifierFlags: [])
        let field = app.searchFields.firstMatch
        XCTAssert(field.waitForExistence(timeout: 15), "/ does not search")
        sleep(1)
        // What is typed in a field is the field's, also where it is a key elsewhere.
        app.typeText("nz/jk")
        XCTAssertEqual(field.value as? String, "nz/jk")
        // Left while it is typed in, it gives the other tabs their bar.
        app.typeKey("1", modifierFlags: .command)
        XCTAssert(words("Up next", in: app).waitForExistence(timeout: 15), "⌘1 is not Reading")
        sleep(1)
        XCTAssert(app.buttons["Feeds"].firstMatch.isHittable, "the tabs are gone after a search")
    }
}
