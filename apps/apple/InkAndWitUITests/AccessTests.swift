import XCTest

/// Looks at the main screens as a member does who set their text large, and has Apple's own audit
/// go over them: contrast, pressable sizes, names, and text that is cut off or does not grow.
@MainActor
final class AccessTests: XCTestCase {
    /// Each screen, how it is opened, and words that say it is there.
    private static let screens: [(name: String, arguments: [String], words: String)] = [
        ("reading", [], "Up next"),
        ("periodicals", ["-place", "periodicals"], "Prompt injection"),
        ("bulletin", ["-place", "librarian", "-librarian", "bulletin"], "Two of your sources"),
        ("chat", ["-place", "librarian", "-librarian", "chat"], "small, replaceable tools"),
        ("encyclopedia", ["-place", "librarian", "-librarian", "encyclopedia"], "Recent changes"),
        ("search", ["-place", "search", "-search", "agents"], "Your note"),
        ("failed", ["-item", "f1"], "Not read"),
        ("more-membership", ["-more", "membership"], "Member since"),
        ("more-librarian", ["-more", "librarian"], "How bold it may be"),
        ("more-about", ["-more", "about"], "a book on urban trees"),
        ("more-desk", ["-more", "desk"], "Why now"),
        ("more-draft", ["-more", "draft"], " characters"),
        ("more-collection", ["-more", "collection"], "4 items"),
    ]

    private func open(_ arguments: [String], waitingFor words: String?) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-demo", "YES", "-night", "NO", "-still", "YES"] + arguments
        app.launch()
        // In large text the words may be further down than a list has drawn, so it is only given time.
        guard let words else {
            sleep(8)
            return app
        }
        let there = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
        XCTAssert(there.waitForExistence(timeout: 60), "\(arguments) shows nothing")
        sleep(1)
        return app
    }

    /// Where the system's floating bars are at the bottom of the screen.
    private static func bars(of app: XCUIApplication) -> CGFloat {
        [app.tabBars.firstMatch, app.toolbars.firstMatch, app.searchFields.firstMatch]
            .filter(\.exists).map(\.frame.minY).filter { $0 > app.frame.midY }.min()
            ?? app.frame.maxY
    }

    /// What the audit says of things this app does not draw, or cannot know of them (decision 1133).
    private static func isTheSystems(_ issue: XCUIAccessibilityAuditIssue, _ bottom: CGFloat) -> Bool {
        // It calls every small system style "partially unsupported", because those stop shrinking
        // below the usual size. Text that does not grow at all has other words, and is a fault.
        if issue.auditType == .dynamicType { return issue.compactDescription.contains("partially") }
        guard let element = issue.element else { return false }
        // What lies under a floating bar is read by scrolling it out from there. The bar fades what
        // is a little above it too.
        if issue.auditType == .contrast, element.frame.maxY > bottom - 24 { return true }
        // The system's search field: its button, and its words where they do not fit.
        if element.elementType == .searchField || element.label == "Clear text" { return true }
        // A title in the demo library ends in the word "button".
        return issue.auditType == .trait && element.label.contains("undo button")
    }

    func testScreensInLargeText() {
        for screen in Self.screens {
            let app = open(
                screen.arguments + [
                    "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL",
                ], waitingFor: nil)
            let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            shot.name = "large-\(screen.name)-light"
            shot.lifetime = .keepAlways
            add(shot)
            app.terminate()
        }
    }

    func testAppleFindsNothingInItsAudit() throws {
        continueAfterFailure = true
        executionTimeAllowance = 1500
        for screen in Self.screens {
            var found: [String] = []
            let app = open(screen.arguments, waitingFor: screen.words)
            let covered = Self.bars(of: app)
            try app.performAccessibilityAudit { issue in
                if Self.isTheSystems(issue, covered) { return true }
                let element = issue.element.map { "\($0.elementType.rawValue) “\($0.label.prefix(60))”" }
                found.append("\(screen.name): \(issue.compactDescription) \(element ?? "")")
                return true
            }
            app.terminate()
            XCTAssert(found.isEmpty, "\n" + found.joined(separator: "\n"))
        }
    }
}
