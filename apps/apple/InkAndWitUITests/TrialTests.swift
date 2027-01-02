import XCTest

/// What iOS 27 does with a press on the switch over a scrolled list. Taken away again.
@MainActor
final class TrialTests: XCTestCase {
    private func open(_ arguments: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.wakesInTheMorning()
        app.launchArguments = ["-demo", "YES", "-still", "YES", "-AppleLanguages", "(en)", "-AppleLocale", "en_GB"] + arguments
        app.launch()
        return app
    }

    func testTheSwitch() {
        executionTimeAllowance = 1200
        for trial in 0...6 {
            let app = open(["-trial", "\(trial)"])
            guard app.staticTexts["Up next"].waitForExistence(timeout: 60) else {
                print("TRIAL \(trial): no list")
                continue
            }
            app.collectionViews.firstMatch.swipeUp(velocity: .slow)
            sleep(1)
            let control = app.segmentedControls.firstMatch
            let archive = control.buttons["Archive"]
            let could = archive.isHittable
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = "trial-\(trial)"
            shot.lifetime = .keepAlways
            add(shot)
            archive.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            sleep(2)
            print(
                "TRIAL \(trial): hittable \(could), chosen \(app.segmentedControls.firstMatch.buttons["Archive"].isSelected), "
                    + "an article opened \(app.webViews.firstMatch.exists), bar \(app.navigationBars.firstMatch.identifier)")
            app.terminate()
        }
    }

    func testTheIconsMenu() {
        let app = open([])
        _ = app.staticTexts["Up next"].waitForExistence(timeout: 60)
        XCUIDevice.shared.press(.home)
        sleep(2)
        let home = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let icon = home.icons["Ink & Wit staging"].firstMatch
        for _ in 0..<3 where !icon.isHittable { home.swipeLeft() }
        icon.press(forDuration: 1.5)
        sleep(3)
        let words = home.descendants(matching: .any).matching(NSPredicate(format: "label != ''"))
            .allElementsBoundByIndex.map { "\($0.elementType.rawValue) \($0.label) \($0.frame)" }
        print("MENU \(words.joined(separator: " | "))")
    }
}
