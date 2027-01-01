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
        app.launchArguments = ["-demo", "YES", "-night", "NO", "-still", "YES"] + arguments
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
        app.cells.firstMatch.tap()
        XCTAssert(isOpen(app))
        // The next text of the list, which the list then marks.
        app.typeKey("j", modifierFlags: [])
        XCTAssert(
            app.cells.element(boundBy: 1).wait(for: \.isSelected, toEqual: true, timeout: 15),
            "j did not go to the next text")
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
        XCTAssertEqual(app.cells.count, count)
    }

    func testKeysLeadToEachPlace() {
        let app = open()
        XCTAssert(words("Up next", in: app).waitForExistence(timeout: 60))
        app.typeKey("3", modifierFlags: .command)
        XCTAssert(words("Prompt injection", in: app).waitForExistence(timeout: 15), "⌘3 is not Feeds")
        app.typeKey("6", modifierFlags: .command)
        XCTAssert(words("Why now", in: app).waitForExistence(timeout: 15), "⌘6 is not the Writing desk")
        app.typeKey("n", modifierFlags: [])
        XCTAssert(app.navigationBars["Add"].waitForExistence(timeout: 15), "n does not add")
        app.typeKey(.escape, modifierFlags: [])
        XCTAssert(app.navigationBars["Add"].waitForNonExistence(timeout: 15), "Escape does not close it")
        app.typeKey("/", modifierFlags: [])
        let field = app.searchFields.firstMatch
        XCTAssert(field.waitForExistence(timeout: 15), "/ does not search")
        sleep(1)
        // What is typed in a field is the field's, also where it is a key elsewhere.
        app.typeText("nz/jk")
        XCTAssertEqual(field.value as? String, "nz/jk")
    }

    /// What answers to which key, before anything was pressed and after: says it all in one failure.
    func testWhatAnswersToKeys() {
        continueAfterFailure = true
        var said: [String] = []
        func press(
            _ app: XCUIApplication, _ key: String, _ modifiers: XCUIElement.KeyModifierFlags,
            _ name: String, _ shows: String
        ) {
            app.typeKey(key, modifierFlags: modifiers)
            said.append("\(name): \(words(shows, in: app).waitForExistence(timeout: 5) ? "yes" : "NO")")
        }
        // Whether the first key is lost, or this one.
        for (key, shows) in [("3", "Prompt injection"), ("2", "Choose something to read")] {
            let app = open()
            XCTAssert(words("Up next", in: app).waitForExistence(timeout: 60))
            sleep(5)
            press(app, key, .command, "first ⌘\(key)", shows)
            press(app, key, .command, "again ⌘\(key)", shows)
            press(app, "3", .command, "then ⌘3", "Prompt injection")
            press(app, ",", .command, "⌘,", "Membership card of")
            app.typeKey(.escape, modifierFlags: [])
            sleep(1)
            said.append("Escape closed it: \(!words("Membership card of", in: app).exists)")
            press(app, "n", .command, "⌘N", "Paste")
            app.typeKey(.escape, modifierFlags: [])
            sleep(1)
            press(app, "f", [.command, .option], "⌥⌘F", "Any kind")
            app.typeKey(.escape, modifierFlags: [])
            press(app, "1", .command, "⌘1", "Up next")
            said.append("tabs after a search: \(app.buttons["Feeds"].exists)")
            app.terminate()
        }
        let app = open(["-item", "a1"])
        XCTAssert(isOpen(app))
        sleep(2)
        press(app, "i", .command, "⌘I", "Key points")
        press(app, "i", .command, "⌘I again", "Key points")
        said.append("menu bars: \(app.menuBars.count), items: "
            + app.menuBarItems.allElementsBoundByIndex.map(\.label).joined(separator: ", "))
        XCTFail(said.joined(separator: "\n"))
    }
}
