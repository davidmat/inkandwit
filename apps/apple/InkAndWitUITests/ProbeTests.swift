import XCTest

@MainActor
final class ProbeTests: XCTestCase {
    private func probe(_ plain: Bool) {
        let app = XCUIApplication()
        app.launchArguments = ["-demo", "YES", "-plainmenu", plain ? "YES" : "NO"]
        app.launch()
        let button = app.buttons.matching(
            NSPredicate(format: "label CONTAINS %@", "The bitter lesson, revisited")
        ).firstMatch
        XCTAssert(button.waitForExistence(timeout: 30))
        button.tap()
        let words = app.webViews.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", "Researchers seek to leverage")
        ).firstMatch
        XCTAssert(words.waitForExistence(timeout: 20))
        sleep(4)
        let web = app.webViews.firstMatch
        let spot = words.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.12))
        var said: [String] = ["\(words.frame) \(web.frame)"]
        func look(_ name: String) {
            for moment in 0..<3 {
                let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
                shot.name = "probe-\(plain ? "plain" : "ours")-\(name)-\(["a", "b", "c"][moment])"
                shot.lifetime = .keepAlways
                add(shot)
                sleep(1)
            }
            let menus = app.debugDescription.split(separator: "\n").filter {
                $0.contains("Menu") || $0.contains("Copy") || $0.contains("Highlight")
            }
            said.append("\(name): \(menus.map { $0.trimmingCharacters(in: .whitespaces) })")
        }
        spot.press(forDuration: 1)
        look("press")
        spot.tap()
        look("tap")
        spot.doubleTap()
        look("double")
        spot.press(forDuration: 2.5)
        look("long")
        XCTFail(said.joined(separator: "\n"))
    }

    func testOurs() { probe(false) }
    func testPlain() { probe(true) }
}
