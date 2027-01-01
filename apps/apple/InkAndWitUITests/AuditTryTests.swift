import XCTest

/// Finds what Apple's audit hangs on at an iPad. Taken away again.
@MainActor
final class AuditTryTests: XCTestCase {
    private func audit(_ kind: XCUIAccessibilityAuditType, _ arguments: [String]) throws {
        executionTimeAllowance = 60
        let app = XCUIApplication()
        app.launchArguments = ["-demo", "YES", "-night", "NO", "-still", "YES"] + arguments
        app.launch()
        sleep(6)
        let began = Date.now
        var found: [String] = []
        try app.performAccessibilityAudit(for: kind) { issue in
            found.append("\(issue.compactDescription) “\(issue.element?.label.prefix(50) ?? "-")”")
            return true
        }
        XCTFail("took \(Int(Date.now.timeIntervalSince(began))) s: \(found.joined(separator: "; "))")
    }

    func testContrastReading() throws { try audit(.contrast, []) }
    func testContrastBulletin() throws { try audit(.contrast, ["-place", "librarian", "-librarian", "bulletin"]) }
    func testElementDetectionReading() throws { try audit(.elementDetection, []) }
    func testElementDetectionBulletin() throws { try audit(.elementDetection, ["-place", "librarian", "-librarian", "bulletin"]) }
    func testHitRegionReading() throws { try audit(.hitRegion, []) }
    func testHitRegionBulletin() throws { try audit(.hitRegion, ["-place", "librarian", "-librarian", "bulletin"]) }
    func testSufficientElementDescriptionReading() throws { try audit(.sufficientElementDescription, []) }
    func testSufficientElementDescriptionBulletin() throws { try audit(.sufficientElementDescription, ["-place", "librarian", "-librarian", "bulletin"]) }
    func testDynamicTypeReading() throws { try audit(.dynamicType, []) }
    func testDynamicTypeBulletin() throws { try audit(.dynamicType, ["-place", "librarian", "-librarian", "bulletin"]) }
    func testTraitReading() throws { try audit(.trait, []) }
    func testTraitBulletin() throws { try audit(.trait, ["-place", "librarian", "-librarian", "bulletin"]) }
}
