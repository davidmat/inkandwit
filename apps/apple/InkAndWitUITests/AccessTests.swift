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
            try app.performAccessibilityAudit { issue in
                let element = issue.element.map { "\($0.elementType.rawValue) “\($0.label.prefix(60))”" }
                found.append("\(screen.name): \(issue.compactDescription) \(element ?? "")")
                return true
            }
            app.terminate()
            XCTAssert(found.isEmpty, "\n" + found.joined(separator: "\n"))
        }
    }
}
