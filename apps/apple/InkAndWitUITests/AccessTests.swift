import XCTest

/// Looks at the main screens as a member does who set their text large, and has Apple's own audit
/// go over them: contrast, pressable sizes, names and text that does not grow.
@MainActor
final class AccessTests: XCTestCase {
    /// Each screen, how it is opened, and words that say it is there.
    private static let screens: [(name: String, arguments: [String], words: String)] = [
        ("reading", [], "Up next"),
        ("periodicals", ["-place", "periodicals"], "Prompt injection"),
        ("sources", ["-place", "periodicals", "-sources", "YES"], "Add a list from another reader"),
        ("source-settings", ["-place", "periodicals", "-source", "src1"], "Open entries as"),
        ("bulletin", ["-place", "librarian", "-librarian", "bulletin"], "Two of your sources"),
        ("chat", ["-place", "librarian", "-librarian", "chat"], "small, replaceable tools"),
        ("encyclopedia", ["-place", "librarian", "-librarian", "encyclopedia"], "Recent changes"),
        ("search", ["-place", "search", "-search", "agents"], "Your note"),
        ("reader", ["-item", "a1"], "Seventy years"),
        ("page", ["-place", "librarian", "-librarian", "encyclopedia"], "built around a model"),
        ("failed", ["-item", "f1"], "Not read"),
        ("more-membership", ["-more", "membership"], "Delete your account"),
        ("new-member", ["-new", "YES"], "Welcome to your library"),
        ("more-librarian", ["-more", "librarian"], "How bold it may be"),
        ("more-about", ["-more", "about"], "a book on urban trees"),
        ("more-desk", ["-more", "desk"], "Why now"),
        ("more-draft", ["-more", "draft"], " characters"),
        ("more-collection", ["-more", "collection"], "4 items"),
    ]

    private func open(_ arguments: [String], waitingFor words: String?) -> XCUIApplication {
        let app = XCUIApplication()
        app.wakesInTheMorning()
        app.launchArguments =
            ["-AppleLanguages", "(en)", "-demo", "YES", "-night", "NO", "-still", "YES"] + arguments
        app.launch()
        // In large text the words may be further down than a list has drawn, so it is only given time.
        guard let words else {
            sleep(8)
            return app
        }
        XCTAssert(self.words(words, in: app).waitForExistence(timeout: 60), "\(arguments) shows nothing")
        sleep(1)
        return app
    }

    /// A page of the Encyclopedia is opened from its list.
    private func go(to screen: String, in app: XCUIApplication) {
        guard screen == "page" else { return }
        let link = words("Agent scaffolding", in: app)
        _ = link.waitForExistence(timeout: 60)
        for _ in 0..<8 where !link.isHittable { app.swipeUp() }
        link.tap()
        sleep(4)
    }

    private func words(_ words: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    /// The part of the screen between the bars, where nothing lies over what is read.
    private static func between(barsOf app: XCUIApplication) -> ClosedRange<CGFloat> {
        let top = app.navigationBars.allElementsBoundByIndex.map(\.frame.maxY).max() ?? 0
        let middle = app.frame.midY
        let bottom =
            [app.tabBars.firstMatch, app.toolbars.firstMatch, app.searchFields.firstMatch]
            .filter(\.exists).map(\.frame.minY).filter { $0 > middle }.min() ?? app.frame.maxY
        // A bar fades what is a little beside it too, and a place's switch stands under the bar.
        return min(top + 72, middle)...max(bottom - 72, middle)
    }

    /// What the audit says of things this app does not draw, or cannot know of them (decision 1133).
    private static func isTheSystems(
        _ issue: XCUIAccessibilityAuditIssue, _ between: ClosedRange<CGFloat>, card: CGRect?,
        isPad: Bool
    ) -> Bool {
        // It names no element where it only saw a spot on the screen: glass, or the membership card.
        // On an iPad it also takes the text that shows beside a sheet for text nobody can reach.
        guard let element = issue.element else {
            return issue.auditType == .contrast || issue.auditType == .dynamicType
                || (isPad && issue.auditType == .elementDetection)
        }
        // It calls every small system style "partially unsupported", because those stop shrinking
        // below the usual size. Text that does not grow at all has other words, and is a fault.
        if issue.auditType == .dynamicType { return issue.compactDescription.contains("partially") }
        // What lies under a bar is read by scrolling it out from there. The rows of a list are drawn
        // alike, so those in the middle are judged for all of them.
        if issue.auditType == .contrast, !between.contains(element.frame.midY) { return true }
        // The words on the membership card lie on its foil, which has no one colour to measure. VoiceOver
        // reads them from the card itself.
        if issue.auditType == .contrast, let card, card.contains(element.frame) { return true }
        // In a text, what is left of a line after a link is an element of its own, as its full stop,
        // and nobody presses it. The number of a source stands in the line, and is pressed on the room
        // around it (`.cite button::after`), which the audit does not see.
        if issue.auditType == .hitRegion {
            if element.elementType == .staticText { return true }
            if element.label.hasPrefix("Source ") { return true }
        }
        // The button in the system's search field.
        if element.label == "Clear text" { return true }
        // A line of code in an answer is read as it is written.
        if issue.auditType == .sufficientElementDescription, element.label == "undo(change.before)" {
            return true
        }
        // A title in the demo library ends in the word "button".
        return issue.auditType == .trait && element.label.contains("undo button")
    }

    func testScreensInLargeText() {
        for screen in Self.screens {
            let app = open(
                screen.arguments + [
                    "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL",
                ], waitingFor: nil)
            go(to: screen.name, in: app)
            let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            shot.name = "large-\(screen.name)-light"
            shot.lifetime = .keepAlways
            add(shot)
            // The words that say the screen is there can be further down in large text, and are reached.
            let sought = words(screen.words, in: app)
            for _ in 0..<8 where !sought.exists { app.swipeUp() }
            XCTAssert(sought.exists, "\(screen.name) never shows “\(screen.words)”")
            app.terminate()
        }
    }

    func testAppleFindsNothingInItsAudit() throws {
        continueAfterFailure = true
        executionTimeAllowance = 1500
        for screen in Self.screens {
            var found: [String] = []
            let app = open(screen.arguments, waitingFor: screen.name == "page" ? nil : screen.words)
            go(to: screen.name, in: app)
            XCTAssert(words(screen.words, in: app).waitForExistence(timeout: 30), screen.name)
            let between = Self.between(barsOf: app)
            let printed = app.buttons.matching(
                NSPredicate(format: "label BEGINSWITH 'Membership card of'")
            ).firstMatch
            // Turned a little, its words can reach a point past its frame.
            let card = printed.exists ? printed.frame.insetBy(dx: -8, dy: -8) : nil
            let isPad = UIDevice.current.userInterfaceIdiom == .pad
            // On an iPad it never ends looking at text that grows, and it measures contrast against what
            // stands beside a column or behind a sheet. The same screens in the same inks are judged for
            // both on an iPhone (decision 1575).
            let kinds: XCUIAccessibilityAuditType =
                isPad
                ? .all.subtracting([.textClipped, .dynamicType, .contrast]) : .all.subtracting(.textClipped)
            // Not for cut-off text: it makes the text larger and calls what then leaves the screen cut
            // off, in a page that scrolls. The pictures in large text are for that.
            try app.performAccessibilityAudit(for: kinds) { issue in
                if Self.isTheSystems(issue, between, card: card, isPad: isPad) { return true }
                let element = issue.element.map { "\($0.elementType.rawValue) “\($0.label.prefix(60))”" }
                found.append("\(screen.name): \(issue.compactDescription) \(element ?? "")")
                return true
            }
            app.terminate()
            XCTAssert(found.isEmpty, "\n" + found.joined(separator: "\n"))
        }
    }

    /// With VoiceOver on, the way to Undo takes longer than the notice stays for others (WCAG 2.2.1).
    func testUndoWaitsForWhoUsesVoiceOver() {
        let app = open(["-place", "reference", "-voiceover", "YES"], waitingFor: nil)
        let row = app.cells.firstMatch
        XCTAssert(row.waitForExistence(timeout: 30))
        let count = app.cells.count
        row.press(forDuration: 1.2)
        let delete = app.buttons["Delete"]
        XCTAssert(delete.waitForExistence(timeout: 15))
        delete.tap()
        let undo = app.buttons["Undo"].firstMatch
        XCTAssert(undo.waitForExistence(timeout: 15))
        sleep(12)
        XCTAssert(undo.exists, "the notice went by itself")
        XCTAssert(app.buttons["Dismiss"].exists)
        XCTAssertEqual(app.cells.count, count - 1)
        undo.tap()
        XCTAssert(undo.waitForNonExistence(timeout: 15))
        XCTAssertEqual(app.cells.count, count)
    }
}
