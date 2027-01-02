import Network
import XCTest

/// A page shared from Safari: what only the system can hand over, and no test of one class can show
/// (decision 1143). Nobody is signed in, so the share sheet saves nothing and stays.
@MainActor
final class SafariShareTests: XCTestCase {
    private let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    private let title = "A page of the test"
    private let sentence = "Seven lanterns hung above the café door."

    func testSafariHandsOverThePage() async throws {
        continueAfterFailure = false
        // The system knows the share sheet's way in once the app was there.
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-demo", "YES", "-still", "YES"]
        app.launch()
        app.terminate()

        let page = try await OnePage(
            "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
                + "<title>\(title)</title><h1>\(title)</h1><p>\(sentence)</p>")
        defer { page.close() }
        safari.launchArguments = ["-AppleLanguages", "(en)"]
        safari.open(page.address)
        let words = safari.webViews.staticTexts[sentence].firstMatch
        XCTAssert(words.waitForExistence(timeout: 60), step("Safari shows the page"))

        press(share, "Share is pressed")
        press(way, "Ink & Wit is chosen in the share sheet")

        let answer = anywhere("sign in first")
        XCTAssert(answer.waitForExistence(timeout: 60), step("The share sheet's page says what became of it"))
        let handed = answer.value as? String ?? ""
        XCTAssert(handed.hasPrefix(page.address.absoluteString), "Another address came: \(handed.prefix(300))")
        XCTAssert(handed.contains(sentence), "The page did not come along: \(handed.prefix(300))")
    }

    // MARK: The way there

    /// In the bar, or in the menu beside the address, as Safari's own setting for its bar has it.
    private func share() -> XCUIElement? {
        let named = NSPredicate(format: "identifier == 'ShareButton' OR label BEGINSWITH 'Share'")
        if let button = pressable(safari.buttons.matching(named)) { return button }
        let more = NSPredicate(
            format: "identifier IN {'MoreMenuButton', 'PageFormatMenuButton'} OR label IN {'More', 'Page Menu'}")
        pressable(safari.buttons.matching(more))?.tap()
        return nil
    }

    /// In the row of apps, or behind its last sign.
    private func way() -> XCUIElement? {
        let named = NSPredicate(format: "label BEGINSWITH 'Ink & Wit'")
        for kind in [safari.cells, safari.buttons, safari.switches] {
            if let found = pressable(kind.matching(named)) { return found }
        }
        let more = NSPredicate(format: "label == 'More'")
        if let last = pressable(safari.cells.matching(more)) {
            last.tap()
        } else if let first = safari.cells.allElementsBoundByIndex.first {
            first.swipeLeft()
        }
        return nil
    }

    private func pressable(_ found: XCUIElementQuery) -> XCUIElement? {
        found.allElementsBoundByIndex.first { $0.exists && $0.isHittable }
    }

    /// Looks for it until it is there: on the way a menu or a list may have to open first.
    private func press(_ find: () -> XCUIElement?, _ name: String) {
        let end = Date.now + 45
        while Date.now < end {
            if let found = find() { return found.tap() }
            _ = safari.wait(for: .runningBackground, timeout: 1)
        }
        XCTFail(step(name))
    }

    private func anywhere(_ words: String) -> XCUIElement {
        safari.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    private func step(_ name: String) -> String {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "safari-share"
        shot.lifetime = .keepAlways
        add(shot)
        let there = [safari.buttons, safari.cells].flatMap(\.allElementsBoundByIndex)
            .map { "\($0.label) [\($0.identifier)]" }
        return "Not reached: \(name). There were: \(there.joined(separator: ", "))"
    }
}

/// One page on this device's own address, for as long as the test needs it.
private final class OnePage: Sendable {
    let address: URL
    private let listener: NWListener

    init(_ html: String) async throws {
        let settings = NWParameters.tcp
        settings.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: settings)
        let body = Data(html.utf8)
        let head =
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n"
            + "Content-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        listener.newConnectionHandler = { visitor in
            visitor.start(queue: .global())
            visitor.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { _, _, _, _ in
                visitor.send(
                    content: Data(head.utf8) + body, completion: .contentProcessed { _ in visitor.cancel() })
            }
        }
        let states = AsyncStream<NWListener.State> { said in
            listener.stateUpdateHandler = { said.yield($0) }
        }
        listener.start(queue: .global())
        for await state in states {
            if case .failed(let error) = state { throw error }
            if state == .ready { break }
        }
        self.listener = listener
        address = try XCTUnwrap(URL(string: "http://127.0.0.1:\(listener.port?.rawValue ?? 0)/page"))
    }

    func close() { listener.cancel() }
}
