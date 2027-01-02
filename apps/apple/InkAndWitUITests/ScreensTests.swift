import UIKit
import Vision
import XCTest

/// Walks the app on the demo library and takes a picture of each screen, by day and by night.
@MainActor
final class ScreensTests: XCTestCase {
    private let article = "The bitter lesson, revisited"

    private func open(_ arguments: [String] = [], dark: Bool = false, still: Bool = true)
        -> XCUIApplication
    {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.wakesInTheMorning()
        app.launchArguments =
            [
                "-AppleLanguages", "(en)", "-demo", "YES", "-night", dark ? "YES" : "NO", "-still",
                still ? "YES" : "NO",
            ] + arguments
        app.launch()
        return app
    }

    private func picture(_ name: String, dark: Bool) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "\(name)-\(dark ? "dark" : "light")"
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func text(_ app: XCUIApplication, _ words: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    /// Presses the article once nothing covers it: a sheet that closes still does for a moment.
    private func openArticle(_ app: XCUIApplication) {
        let button = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", article)).firstMatch
        wait(
            for: [expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: button)],
            timeout: 30)
        button.tap()
    }

    /// An app the API no longer serves says so over everything, and its library can still be read.
    func testAnAppThatIsTooOld() {
        for dark in [false, true] {
            let app = open(["-old", "YES"], dark: dark)
            XCTAssert(app.buttons["Update"].waitForExistence(timeout: 60))
            sleep(1)
            picture("update", dark: dark)
            app.buttons["Read what is on this iPhone"].tap()
            XCTAssert(text(app, article).waitForExistence(timeout: 15))
            XCTAssertFalse(app.buttons["Update"].exists)
            app.terminate()
        }
    }

    private func walk(dark: Bool) {
        let app = open(dark: dark)
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        picture("reading", dark: dark)
        app.collectionViews.firstMatch.swipeUp(velocity: .slow)
        sleep(1)
        picture("reading-scrolled", dark: dark)
        // Pressed where it stands: since iOS 27 the system tells a test that the row behind it is there,
        // while a press does reach the switch.
        for view in ["All", "Unread"] {
            let segment = app.segmentedControls.firstMatch.buttons[view]
            segment.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            XCTAssert(
                segment.wait(for: \.isSelected, toEqual: true, timeout: 10), "the switch is not pressed")
        }
        // Which opens at its top again.
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 15))

        app.buttons["Add"].tap()
        XCTAssert(app.textFields["Paste a link"].waitForExistence(timeout: 15))
        picture("add", dark: dark)
        app.buttons["Close"].tap()

        app.buttons["Account"].tap()
        XCTAssert(text(app, "Writing desk").waitForExistence(timeout: 15))
        sleep(1)
        picture("account", dark: dark)
        for _ in 0..<3 where !app.buttons["Sign out"].exists { app.swipeUp(velocity: .slow) }
        XCTAssert(app.buttons["Sign out"].exists, "no way to sign out")
        sleep(1)
        picture("account-end", dark: dark)
        app.buttons["Close"].tap()

        openArticle(app)
        XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
        // The first text after a launch may take WebKit a while to paint.
        for _ in 0..<30 where !isPainted { sleep(1) }
        XCTAssert(isPainted, "the text was never painted")
        sleep(2)
        picture("reader", dark: dark)

        app.buttons["Details"].tap()
        XCTAssert(app.staticTexts["Summary"].waitForExistence(timeout: 15))
        picture("details", dark: dark)
        app.terminate()

        for (item, name, words) in [
            ("p1", "pdf", "A demo page in place"), ("rec1", "recording", "We print on Thursdays"),
            ("v1", "video", "general methods"),
        ] {
            let media = open(["-item", item], dark: dark)
            XCTAssert(media.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
            XCTAssert(text(media, words).waitForExistence(timeout: 30), "\(name) shows no text")
            sleep(3)
            picture(name, dark: dark)
            media.terminate()
        }

        let search = open(["-place", "search", "-search", "agents"], dark: dark)
        XCTAssert(text(search, "Your note").waitForExistence(timeout: 60))
        picture("search", dark: dark)
        search.terminate()

        // The same question without a connection: what the phone itself holds.
        let away = open(["-place", "search", "-search", "bitter", "-away", "YES"], dark: dark)
        XCTAssert(text(away, "Without a connection").waitForExistence(timeout: 60))
        XCTAssert(text(away, "bitter lesson").waitForExistence(timeout: 60))
        picture("search-offline", dark: dark)
        away.terminate()

        let reference = open(["-place", "reference"], dark: dark)
        XCTAssert(reference.cells.firstMatch.waitForExistence(timeout: 60))
        picture("reference", dark: dark)
        reference.terminate()

        let periodicals = open(["-place", "periodicals"], dark: dark)
        XCTAssert(text(periodicals, "Prompt injection").waitForExistence(timeout: 60))
        picture("periodicals", dark: dark)
        periodicals.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Sources'"))
            .firstMatch.tap()
        // The names of the feeds are in the list behind it too, so the sheet is known by its bar.
        XCTAssert(periodicals.navigationBars["Sources"].waitForExistence(timeout: 15))
        picture("sources", dark: dark)
        periodicals.terminate()

        let subscribe = open(
            ["-place", "periodicals", "-sources", "YES", "-subscribe", "fieldnotes.example.org"],
            dark: dark)
        let link = subscribe.buttons["Subscribe"].firstMatch
        XCTAssert(link.waitForExistence(timeout: 60))
        link.tap()
        XCTAssert(text(subscribe, "Field Notes on Software").waitForExistence(timeout: 30))
        picture("subscribe", dark: dark)
        subscribe.terminate()

        for (place, words) in [
            ("bulletin", "Two of your sources disagree"), ("chat", "small, replaceable tools"),
            ("encyclopedia", "Recent changes"),
        ] {
            let librarian = open(["-place", "librarian", "-librarian", place], dark: dark)
            XCTAssert(text(librarian, words).waitForExistence(timeout: 60))
            sleep(1)
            picture(place, dark: dark)
            if place == "encyclopedia" {
                text(librarian, "Agent scaffolding").tap()
                XCTAssert(librarian.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
                sleep(2)
                picture("page", dark: dark)
                librarian.buttons["Details"].tap()
                XCTAssert(librarian.staticTexts["Related"].waitForExistence(timeout: 15))
                picture("page-details", dark: dark)
            }
            librarian.terminate()
        }

        // A page that could not be read. The browser itself would ask its site.
        let failed = open(["-item", "f1"], dark: dark)
        XCTAssert(failed.buttons["Open the page"].waitForExistence(timeout: 60))
        picture("failed", dark: dark)
        failed.terminate()

        for (place, words) in [
            ("collections", "Home renovation"), ("collection", "4 items"),
            ("desk", "Why now"), ("draft", " characters"),
            ("deleted", "Crypto is the future"), ("ai", "Ceramic"), ("membership", "Delete your account"),
            ("librarian", "How bold it may be"), ("about", "a book on urban trees"),
            ("publicist", "Most pitches a week"), ("notifications", "At most one a day"),
            ("invitations", "sam@example.com"), ("runs", "Pages written"), ("phone", "Read ahead"),
        ] {
            let more = open(["-more", place], dark: dark)
            XCTAssert(text(more, words).waitForExistence(timeout: 60), "\(place) shows nothing")
            sleep(1)
            picture("more-\(place)", dark: dark)
            more.terminate()
        }

        // The membership card's back.
        let card = open(["-more", "card"], dark: dark)
        let front = card.buttons.matching(
            NSPredicate(format: "label BEGINSWITH 'Membership card of'")
        ).firstMatch
        XCTAssert(front.waitForExistence(timeout: 60))
        front.tap()
        XCTAssert(text(card, "Late fees").waitForExistence(timeout: 15))
        sleep(1)
        picture("card-back", dark: dark)
        card.terminate()

        // The share sheet's page, which the system draws in another app and these pictures in this one.
        for state in ["saved", "waiting", "refused"] {
            let share = open(["-share", state], dark: dark)
            XCTAssert(share.buttons["Close"].waitForExistence(timeout: 60))
            picture("share-\(state)", dark: dark)
            share.terminate()
        }
    }

    func testScreensByDay() { walk(dark: false) }
    func testScreensByNight() { walk(dark: true) }

    func testSignedOut() {
        for dark in [false, true] {
            let app = open(["-signup", "open"], dark: dark)
            XCTAssert(app.buttons["Create an account"].waitForExistence(timeout: 60))
            XCTAssert(app.buttons["Sign in"].exists)
            sleep(1)
            picture("signed-out", dark: dark)
            app.terminate()
        }
    }

    /// Nothing promises an account while none can be made, nor before the API has answered.
    func testSignedOutWhileSignUpIsClosed() {
        for dark in [false, true] {
            let app = open(["-signup", "closed"], dark: dark)
            XCTAssert(text(app, "New accounts are closed at the moment.").waitForExistence(timeout: 60))
            XCTAssert(
                app.links["Ask for an invitation"].exists || app.buttons["Ask for an invitation"].exists)
            XCTAssertFalse(app.buttons["Create an account"].exists)
            sleep(1)
            picture("signed-out-closed", dark: dark)
            app.terminate()
        }
        let app = open(["-signup", "unknown"])
        XCTAssert(app.buttons["Sign in"].waitForExistence(timeout: 60))
        sleep(2)
        XCTAssertFalse(app.buttons["Create an account"].exists)
        XCTAssertFalse(text(app, "New accounts are closed at the moment.").exists)
    }

    /// Left to move by itself, as it does in a hand: it turns over, and back.
    func testTheMembershipCardTurnsOver() {
        let app = open(["-more", "card"], still: false)
        let front = app.buttons.matching(
            NSPredicate(format: "label BEGINSWITH 'Membership card of'")
        ).firstMatch
        XCTAssert(front.waitForExistence(timeout: 60))
        front.tap()
        let back = text(app, "Late fees")
        XCTAssert(back.waitForExistence(timeout: 15))
        back.tap()
        XCTAssert(front.waitForExistence(timeout: 15))
    }

    func testNothingIsShownBeforeTheMemberAllowsAI() {
        let app = open(["-asks", "YES"])
        XCTAssert(app.buttons["Allow"].waitForExistence(timeout: 60))
        for name in ["Anthropic", "Google", "Cloudflare", "Ceramic", "OpenAI"] {
            for _ in 0..<3 where !text(app, name).isHittable { app.swipeUp(velocity: .slow) }
            XCTAssert(text(app, name).exists, name)
        }
        XCTAssertFalse(app.tabBars.firstMatch.exists, "the library is open already")
        app.swipeDown()
        sleep(1)
        picture("permission", dark: false)
        app.buttons["Allow"].tap()
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        app.terminate()

        let other = open(["-asks", "YES"])
        XCTAssert(other.buttons["Don’t allow, sign out"].waitForExistence(timeout: 60))
        other.buttons["Don’t allow, sign out"].tap()
        XCTAssert(other.buttons["Sign in"].waitForExistence(timeout: 30))
        XCTAssert(other.links["Privacy policy"].exists || other.buttons["Privacy policy"].exists)
    }

    func testANewMemberIsToldHowToFillTheLibrary() {
        for dark in [false, true] {
            let app = open(["-new", "YES"], dark: dark)
            XCTAssert(text(app, "Welcome to your library").waitForExistence(timeout: 60))
            sleep(1)
            picture("new-member", dark: dark)
            app.segmentedControls.buttons["Archive"].tap()
            XCTAssert(text(app, "Nothing archived").waitForExistence(timeout: 15))
            app.segmentedControls.buttons["Unread"].tap()
            app.buttons["Add a link or a file"].tap()
            XCTAssert(app.textFields["Paste a link"].waitForExistence(timeout: 15))
            app.terminate()
        }
    }

    /// Brings something of the sheet on top into sight, which the sheet grows for first.
    private func show(_ element: XCUIElement, in app: XCUIApplication) {
        let sheet = app.collectionViews.firstMatch
        for _ in 0..<10 where !(element.exists && element.isHittable) { sheet.swipeUp(velocity: .slow) }
    }

    func testDetailsLeadOn() {
        executionTimeAllowance = 600
        for dark in [false, true] {
            let app = open(["-item", "a1"], dark: dark)
            XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
            app.buttons["Details"].tap()
            XCTAssert(app.staticTexts["Summary"].waitForExistence(timeout: 15))
            let tags = app.staticTexts.matching(
                NSPredicate(format: "label BEGINSWITH 'Tags: ' AND label CONTAINS 'scaling'")
            ).firstMatch
            show(tags, in: app)
            XCTAssert(tags.exists, "no tags")
            picture("details-topics", dark: dark)
            let link = app.buttons.matching(
                NSPredicate(format: "label CONTAINS 'why every agent needs an undo button'")
            ).firstMatch
            show(link, in: app)
            XCTAssert(link.exists, "no links")
            sleep(1)
            picture("details-links", dark: dark)
            let process = app.switches["Do not process"].firstMatch
            show(process, in: app)
            XCTAssert(process.exists, "no switches")
            sleep(1)
            picture("details-settings", dark: dark)
            app.terminate()
        }

        let app = open(["-item", "a1"])
        XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
        app.buttons["Details"].tap()
        let link = app.buttons.matching(
            NSPredicate(format: "label CONTAINS 'why every agent needs an undo button'")
        ).firstMatch
        XCTAssert(app.staticTexts["Summary"].waitForExistence(timeout: 15))
        show(link, in: app)
        link.swipeLeft()
        let dismiss = app.buttons["Dismiss"].firstMatch
        if dismiss.waitForExistence(timeout: 5) { dismiss.tap() }
        XCTAssert(text(app, "Link dismissed.").waitForExistence(timeout: 15))
        XCTAssert(link.waitForNonExistence(timeout: 15))
        let topic = app.buttons["AI agents"].firstMatch
        for _ in 0..<10 where !(topic.exists && topic.isHittable) {
            app.collectionViews.firstMatch.swipeDown(velocity: .slow)
        }
        topic.tap()
        // A page has Comment in its bar, and an article has not.
        XCTAssert(app.buttons["Comment"].waitForExistence(timeout: 30), "the Topic's page did not open")
    }

    func testAPageIsReportedAndNoLongerShared() {
        let app = open(["-item", "a1"])
        XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
        app.buttons["More"].tap()
        app.buttons["Report a problem…"].tap()
        let send = app.buttons["Share with the admin"]
        XCTAssert(send.waitForExistence(timeout: 15))
        sleep(1)
        picture("report", dark: false)
        send.tap()
        XCTAssert(text(app, "Shared with the admin for 30 days.").waitForExistence(timeout: 15))
        app.buttons["Details"].tap()
        XCTAssert(text(app, "The admin has not opened it yet.").waitForExistence(timeout: 15))
        picture("details-shared", dark: false)
        app.buttons["Close"].tap()
        app.buttons["More"].tap()
        let stop = app.buttons["Stop sharing with the admin"]
        XCTAssert(stop.waitForExistence(timeout: 15))
        stop.tap()
        XCTAssert(text(app, "No longer shared with the admin.").waitForExistence(timeout: 15))
    }

    /// A row that leads out of the app, over the account sheet: the App Store asks for this one.
    func testDeletingTheAccountLeadsToTheWebApp() {
        let app = open(["-more", "membership"])
        let row = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == 'Delete your account'")).firstMatch
        XCTAssert(row.waitForExistence(timeout: 60))
        for _ in 0..<3 where !row.isHittable { app.swipeUp(velocity: .slow) }
        row.tap()
        let browser = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssert(browser.wait(for: .runningForeground, timeout: 30), "the browser did not open")
        browser.terminate()
    }

    func testSigningOutIsAskedFirst() {
        let app = open()
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        app.buttons["Account"].tap()
        XCTAssert(text(app, "Writing desk").waitForExistence(timeout: 15))
        for _ in 0..<3 where !app.buttons["Sign out"].exists { app.swipeUp(velocity: .slow) }
        app.buttons["Sign out"].tap()
        XCTAssert(app.alerts.firstMatch.waitForExistence(timeout: 15))
        app.alerts.buttons["Stay signed in"].tap()
        XCTAssert(app.buttons["Sign out"].isEnabled)
        app.buttons["Sign out"].tap()
        XCTAssert(app.alerts.firstMatch.waitForExistence(timeout: 15))
        app.alerts.buttons["Sign out"].tap()
        XCTAssert(app.buttons["Sign in"].waitForExistence(timeout: 30))
    }

    func testReadIsASwipeWithUndo() {
        let app = open(["-place", "reading"])
        let name = "Local-first software: you own your data, in spite of the cloud"
        let rows = app.cells.containing(NSPredicate(format: "label CONTAINS %@", name))
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        rows.element(boundBy: rows.count - 1).swipeRight()
        let done = app.buttons["Mark as read"]
        if done.waitForExistence(timeout: 5) { done.tap() }
        XCTAssert(text(app, "Marked “\(name)” as read.").waitForExistence(timeout: 15))
        app.buttons["Undo"].tap()
        XCTAssert(rows.firstMatch.waitForExistence(timeout: 15))
    }

    func testTheViewsOfReadingAndSelectingSeveral() {
        let app = open(["-place", "reading"])
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        let view = { (name: String) in app.segmentedControls.firstMatch.buttons[name] }
        view("Read").tap()
        let read = "The design of everyday things"
        XCTAssert(text(app, read).waitForExistence(timeout: 15))
        sleep(1)
        picture("read", dark: false)
        view("Unread").tap()

        app.buttons["List options"].tap()
        app.buttons["Select"].tap()
        XCTAssert(app.buttons["Select all"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.tabBars.firstMatch.isHittable, "the tab bar covers what is done with them")
        app.collectionViews.firstMatch.swipeUp(velocity: .slow)
        let names = ["Designing calm technology", "Attention is all you need"]
        for name in names {
            let cell = app.cells.containing(NSPredicate(format: "label CONTAINS %@", name))
            cell.element(boundBy: cell.count - 1).tap()
        }
        XCTAssert(app.navigationBars.staticTexts["2 selected"].waitForExistence(timeout: 15))
        sleep(1)
        picture("reading-selected", dark: false)
        app.buttons["Mark as read"].tap()
        XCTAssert(text(app, "Marked 2 items as read.").waitForExistence(timeout: 15))
        view("Read").tap()
        for name in names { XCTAssert(text(app, name).waitForExistence(timeout: 15), name) }
        XCTAssert(app.buttons["List options"].exists, "still selecting")

        // The way back is the same swipe.
        let row = app.cells.containing(NSPredicate(format: "label CONTAINS %@", read)).firstMatch
        row.swipeRight()
        let unread = app.buttons["Mark as unread"]
        if unread.waitForExistence(timeout: 5) { unread.tap() }
        XCTAssert(text(app, "as unread.").waitForExistence(timeout: 15))
        XCTAssert(row.waitForNonExistence(timeout: 15))
    }

    func testAnEntryIsReadAndSaved() {
        let app = open(["-place", "periodicals"])
        let title = "Mathematicians find a new kind of tiling"
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        XCTAssert(row.waitForExistence(timeout: 60))
        XCTAssert(row.label.contains("Unread"), "says \(row.label)")
        row.tap()
        XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
        XCTAssert(text(app, "The full page could not be read").waitForExistence(timeout: 30))
        let sent = app.webViews.staticTexts.matching(
            NSPredicate(format: "label CONTAINS 'covers the plane without ever repeating'"))
        XCTAssert(sent.firstMatch.waitForExistence(timeout: 15), "the entry has no text")
        XCTAssert(text(app, "Open the page").exists, "the way to the page is not offered")
        sleep(2)
        picture("entry", dark: false)
        app.buttons["Save"].tap()
        XCTAssert(app.buttons["Open in the library"].waitForExistence(timeout: 15))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssert(row.waitForExistence(timeout: 15))
        XCTAssertFalse(row.label.contains("Unread"), "says \(row.label)")

        app.buttons["Mark all as read"].tap()
        XCTAssert(app.buttons["Mark as read"].waitForExistence(timeout: 15))
        picture("mark-all", dark: false)
        app.buttons["Mark as read"].tap()
        XCTAssert(text(app, "You have read everything").waitForExistence(timeout: 15))
    }

    func testASourceIsSetUpAndAFeedIsMade() {
        let app = open(["-place", "periodicals", "-sources", "YES"])
        let settings = app.buttons["Settings of Quanta Magazine"]
        XCTAssert(settings.waitForExistence(timeout: 60))
        settings.tap()
        let name = app.textFields["Name"]
        XCTAssert(name.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["Save"].isEnabled, "there is nothing to save yet")
        picture("source-settings", dark: false)
        name.tap()
        name.typeText("Quanta")
        app.buttons["Save"].tap()
        let renamed = app.buttons["Settings of Quanta"]
        XCTAssert(renamed.waitForExistence(timeout: 15), "the new name is not in the list")
        // The rest of the row still chooses the source.
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Quanta, '")).firstMatch.tap()
        let which = app.buttons["Sources: Quanta"]
        XCTAssert(which.waitForExistence(timeout: 15))
        sleep(1)
        picture("feeds-source", dark: false)
        app.segmentedControls.buttons["Saved"].tap()
        XCTAssert(text(app, "Nothing saved yet").waitForExistence(timeout: 15))
        picture("feeds-saved", dark: false)
        app.terminate()

        let none = open(
            ["-place", "periodicals", "-sources", "YES", "-subscribe", "no-feed.example.org"])
        let add = none.buttons["Subscribe"].firstMatch
        XCTAssert(add.waitForExistence(timeout: 60))
        add.tap()
        let make = none.buttons["Make a feed from this page"]
        XCTAssert(make.waitForExistence(timeout: 30))
        picture("subscribe-none", dark: false)
        make.tap()
        let made = none.buttons["Subscribe to Notes from the engineering team"]
        XCTAssert(made.waitForExistence(timeout: 30))
        made.tap()
        // It was the only one, so the sheet closes and says so.
        XCTAssert(text(none, "Subscribed to Notes from").waitForExistence(timeout: 15))
    }

    func testTheNextEntryIsAPullAway() {
        let app = open(["-place", "periodicals"])
        let title = "Mathematicians find a new kind of tiling"
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        XCTAssert(row.waitForExistence(timeout: 60))
        row.tap()
        let reader = app.webViews.firstMatch
        let shown = { (words: String) in
            app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words))
                .firstMatch.waitForExistence(timeout: 30)
        }
        XCTAssert(shown(title))
        // What comes next is named at the end of the text, so a step is known by what left.
        XCTAssert(
            app.webViews.buttons.matching(
                NSPredicate(format: "label CONTAINS 'Prompt injection is still unsolved'")
            ).firstMatch.waitForExistence(timeout: 15), "the end of the text does not name the next")
        let gone = { (words: String) in
            app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words))
                .firstMatch.waitForNonExistence(timeout: 30)
        }
        sleep(2)
        func pull(from: Double, to: Double) {
            reader.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: from)).press(
                forDuration: 0.05,
                thenDragTo: reader.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: to)),
                withVelocity: .default, thenHoldForDuration: 0.3)
        }
        // A short pull stays.
        pull(from: 0.6, to: 0.52)
        XCTAssert(shown(title))
        pull(from: 0.75, to: 0.2)
        XCTAssert(gone(title), "the next entry did not come")
        XCTAssert(shown("Prompt injection is still unsolved"))
        sleep(1)
        pull(from: 0.25, to: 0.8)
        XCTAssert(shown(title), "the entry before did not come")

        app.buttons["More"].tap()
        XCTAssertFalse(app.buttons["Previous article"].isEnabled)
        app.buttons["Next article"].tap()
        XCTAssert(gone(title))
        XCTAssert(shown("Prompt injection is still unsolved"))
        // The way back is to the list, not to the entry before.
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssert(row.waitForExistence(timeout: 15))
        app.terminate()

        let held = open(["-place", "periodicals", "-pulled", "YES"])
        let again = held.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        XCTAssert(again.waitForExistence(timeout: 60))
        again.tap()
        XCTAssert(held.webViews.staticTexts.firstMatch.waitForExistence(timeout: 30))
        sleep(3)
        picture("entry-pulled", dark: false)
    }

    func testTheTextIsSetAsTheMemberReads() {
        let app = open()
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        openArticle(app)
        XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
        app.buttons["Text size and typeface"].tap()
        let size = app.steppers.firstMatch
        XCTAssert(size.waitForExistence(timeout: 15))
        size.buttons.element(boundBy: 1).tap()
        XCTAssert(text(app, "115").waitForExistence(timeout: 15))
        app.buttons["San Francisco"].tap()
        app.buttons["Wide"].tap()
        sleep(2)
        picture("reader-look", dark: false)
        // It is kept for every text: the other tests' pictures are drawn with what is usual.
        size.buttons.element(boundBy: 0).tap()
        app.buttons["New York"].tap()
        app.buttons["Usual"].tap()
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)).tap()
        XCTAssert(size.waitForNonExistence(timeout: 15))

        // The title that scrolled away is said by the bar.
        app.webViews.firstMatch.swipeUp()
        app.webViews.firstMatch.swipeUp()
        XCTAssert(
            app.navigationBars.staticTexts.matching(
                NSPredicate(format: "label CONTAINS %@", article)
            ).firstMatch.waitForExistence(timeout: 15), "the bar does not say the title")
        XCTAssert(
            app.navigationBars.descendants(matching: .any).matching(
                NSPredicate(format: "label CONTAINS 'min left'")
            ).firstMatch.waitForExistence(timeout: 15), "the bar does not say what is left")
        picture("reader-scrolled", dark: false)
    }

    /// Lines of a text pass behind the bar and the clock, and none of them can be read there.
    func testNothingOfATextShowsBehindTheBar() {
        // Four pages, each by day and by night, on a Mac that may be slow.
        executionTimeAllowance = 600
        for dark in [false, true] {
            look(at: open(["-item", "a1"], dark: dark), "article", dark: dark)
            look(at: open(["-item", "p1"], dark: dark), "pdf", dark: dark)

            let feeds = open(["-place", "periodicals"], dark: dark)
            let entry = feeds.buttons.matching(
                NSPredicate(format: "label CONTAINS 'Mathematicians find a new kind of tiling'")
            ).firstMatch
            XCTAssert(entry.waitForExistence(timeout: 60))
            entry.tap()
            look(at: feeds, "entry", dark: dark)

            let pages = open(["-place", "librarian", "-librarian", "encyclopedia"], dark: dark)
            let page = pages.buttons.matching(NSPredicate(format: "label BEGINSWITH 'AI agents'"))
                .firstMatch
            XCTAssert(page.waitForExistence(timeout: 60))
            for _ in 0..<6 where !page.isHittable { pages.swipeUp() }
            page.tap()
            look(at: pages, "page", dark: dark)
        }
    }

    /// Reads on a little at a time, and looks each time at the corner left of the clock, where a line
    /// of the text begins and nothing else is.
    private func look(at app: XCUIApplication, _ name: String, dark: Bool) {
        let web = app.webViews.firstMatch
        XCTAssert(web.staticTexts.firstMatch.waitForExistence(timeout: 60))
        sleep(2)
        for step in 1...4 {
            let from = web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
            from.press(
                forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -70)),
                withVelocity: .slow, thenHoldForDuration: 0.3)
            sleep(1)
            let contrast = contrastBesideTheClock()
            XCTAssertLessThan(contrast, 6, "\(name) shows behind the bar after step \(step)")
        }
        picture("bar-\(name)", dark: dark)
        XCTAssert(app.navigationBars.buttons.firstMatch.isHittable, "the way back is covered")
    }

    /// The difference between the lightest and the darkest point there, of 255.
    private func contrastBesideTheClock() -> Int {
        let shot = XCUIScreen.main.screenshot().image
        guard let image = shot.cgImage else { return 255 }
        let scale = CGFloat(image.width) / shot.size.width
        // Above the way back, and higher than one line of a text.
        let corner = CGRect(x: 20 * scale, y: 22 * scale, width: 24 * scale, height: 32 * scale)
        guard let part = image.cropping(to: corner) else { return 255 }
        var points = [UInt8](repeating: 0, count: part.width * part.height)
        let drawn = points.withUnsafeMutableBytes { bytes in
            guard
                let context = CGContext(
                    data: bytes.baseAddress, width: part.width, height: part.height,
                    bitsPerComponent: 8, bytesPerRow: part.width,
                    space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
            else { return false }
            context.draw(part, in: CGRect(x: 0, y: 0, width: part.width, height: part.height))
            return true
        }
        guard drawn, let least = points.min(), let most = points.max() else { return 255 }
        return Int(most) - Int(least)
    }

    func testPressingTwiceFitsAColumnOfAPDF() {
        let app = open(["-item", "p1"])
        let words = text(app, "A demo page in place")
        XCTAssert(words.waitForExistence(timeout: 60))
        sleep(3)
        let before = words.frame.width
        words.doubleTap()
        sleep(3)
        XCTAssertGreaterThan(words.frame.width, before * 1.1, "the page was not enlarged")
        picture("pdf-enlarged", dark: false)
        app.webViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).doubleTap()
        sleep(2)
        XCTAssertEqual(words.frame.width, before, accuracy: 2, "the page did not go back")
    }

    /// The text can be there for VoiceOver and not be painted, which only a picture tells. Twenty
    /// openings in one launch were all painted; the blank ones were the first after a launch, which the
    /// test below looks at. So a few are enough here.
    func testTheTextIsPaintedEachTimeItIsOpened() {
        let app = open()
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        var blank: [String] = []
        for time in 1...4 {
            openArticle(app)
            XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
            sleep(2)
            if !isPainted {
                sleep(3)
                let waited = isPainted
                app.webViews.firstMatch.swipeUp()
                sleep(1)
                blank.append("\(time) (after 3 s: \(waited), after a scroll: \(isPainted))")
            }
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 15))
        }
        XCTAssert(blank.isEmpty, "nothing was painted at opening \(blank.joined(separator: ", "))")
    }

    /// A row of a table in an answer is one thing to VoiceOver, with the name of each column.
    func testATableInAnAnswerIsReadByItsRows() {
        let app = open(["-place", "librarian", "-librarian", "chat"])
        XCTAssert(text(app, "small, replaceable tools").waitForExistence(timeout: 60))
        let row = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@", "Every change as a record. What undo costs: One step back"))
        // Slowly, to stop where all of it is in sight. Under the bar it is there to press and not to see.
        let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        for _ in 0..<20 where !row.firstMatch.exists || row.firstMatch.frame.minY < app.frame.height / 3 {
            middle.press(
                forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: 0, dy: 140)),
                withVelocity: .slow, thenHoldForDuration: 0.2)
        }
        XCTAssertEqual(row.count, 1)
        XCTAssert(row.firstMatch.isHittable)
        picture("chat-table", dark: false)
    }

    func testALinkInsideATextOffersTheWayBack() {
        let app = open(["-item", "e1"])
        let link = app.webViews.links["Read the last words first."].firstMatch
        XCTAssert(link.waitForExistence(timeout: 60))
        link.tap()
        let back = app.buttons["Go back"].firstMatch
        XCTAssert(back.waitForExistence(timeout: 10), "no way back is offered")
        picture("text-moved", dark: false)
        back.tap()
        XCTAssert(back.waitForNonExistence(timeout: 10))
        XCTAssert(link.isHittable, "the link is not in sight again")
        // Left without going back, the text takes the offer with it.
        link.tap()
        XCTAssert(back.waitForExistence(timeout: 10))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssert(back.waitForNonExistence(timeout: 4), "the way back outlives its text")
    }

    /// The first text after a launch was now and then blank, and only the first. An even launch opens
    /// it at once, an odd one when a web view was made ready for it. `TEST_RUNNER_LAUNCHES=30` looks
    /// harder than the run of every day.
    func testTheFirstTextAfterALaunchIsPainted() {
        let launches = ProcessInfo.processInfo.environment["LAUNCHES"].flatMap(Int.init) ?? 4
        var blank: [String] = []
        for launch in 1...launches {
            let app = open()
            XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
            if launch % 2 == 1 { sleep(3) }
            openArticle(app)
            XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
            sleep(2)
            if !isPainted {
                picture("blank-\(launch)", dark: false)
                sleep(3)
                let waited = isPainted
                app.webViews.firstMatch.swipeUp()
                sleep(1)
                blank.append("\(launch) (after 3 s: \(waited), after a scroll: \(isPainted))")
            }
            app.terminate()
        }
        XCTAssert(
            blank.isEmpty,
            "nothing was painted at \(blank.count) of \(launches) launches: "
                + blank.joined(separator: ", "))
    }

    /// Whether the middle of the screen shows anything but one colour.
    private var isPainted: Bool {
        guard let screen = XCUIScreen.main.screenshot().image.cgImage else { return false }
        let (width, height) = (screen.width, screen.height)
        let middle = CGRect(x: width / 10, y: height / 3, width: width * 8 / 10, height: height / 3)
        guard let part = screen.cropping(to: middle),
            let context = CGContext(
                data: nil, width: 100, height: 100, bitsPerComponent: 8, bytesPerRow: 100,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
        else { return false }
        context.draw(part, in: CGRect(x: 0, y: 0, width: 100, height: 100))
        guard let data = context.data else { return false }
        let pixels = UnsafeRawBufferPointer(start: data, count: 100 * 100)
        return Int(pixels.max() ?? 0) - Int(pixels.min() ?? 0) > 12
    }

    func testASearchIsThereToComeBackTo() {
        let app = open(["-place", "search", "-search", "agents"])
        // Not the first row: above what was found stands what the search can be held to.
        let found = text(app, "built around a model")
        XCTAssert(found.waitForExistence(timeout: 60))
        found.tap()
        XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
        // While the page slides in, the first button of a bar can still be one of the search's.
        sleep(2)
        app.navigationBars.buttons.firstMatch.tap()
        let field = app.searchFields.firstMatch
        if !field.waitForExistence(timeout: 10) {
            // The system may have folded the field into its tab meanwhile, which opens it again.
            app.tabBars.buttons["Search"].firstMatch.tap()
        }
        XCTAssert(field.waitForExistence(timeout: 15), "the search did not come back")
        // The field keeps what was typed, and shows its button to clear it only now and then.
        let clear = app.buttons["Clear text"].firstMatch
        if clear.waitForExistence(timeout: 5) {
            clear.tap()
        } else if field.value as? String == "agents" {
            field.tap()
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6))
        }
        XCTAssert(
            app.staticTexts["Recent searches"].waitForExistence(timeout: 15),
            "no searches under “\(field.value ?? "")”")
        picture("search-recent", dark: false)
        app.buttons["agents"].firstMatch.tap()
        XCTAssert(text(app, "Your note").waitForExistence(timeout: 15))
    }

    func testPressingAndHoldingSaysWhatAnItemHolds() {
        let app = open()
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        // The summaries are read ahead once the list is there.
        sleep(8)
        let rows = app.cells.containing(NSPredicate(format: "label CONTAINS %@", article))
        rows.element(boundBy: rows.count - 1).press(forDuration: 1.5)
        // The system names the menu to a test and not the preview over it: that is on the picture.
        let read = app.buttons["Mark as read"].firstMatch
        XCTAssert(read.waitForExistence(timeout: 15), "no menu on a row")
        sleep(1)
        picture("peek", dark: false)
        // The edge of the screen is beside the preview, and puts it away.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.5)).tap()
        XCTAssert(read.waitForNonExistence(timeout: 15))
        // A card of Up next has the same menu.
        app.cells.firstMatch.buttons.firstMatch.press(forDuration: 1.5)
        XCTAssert(
            app.buttons["Mark as read"].firstMatch.waitForExistence(timeout: 15),
            "no menu on a card of Up next")
    }

    func testACardIsDiscussedAndTheAnswerKept() {
        let app = open(["-place", "librarian"])
        XCTAssert(text(app, "Two of your sources disagree").waitForExistence(timeout: 60))
        let answer = app.buttons["Show the answer"].firstMatch
        XCTAssert(answer.waitForExistence(timeout: 15))
        answer.tap()
        XCTAssert(app.buttons["I remembered"].waitForExistence(timeout: 15))
        picture("card-answer", dark: false)
        app.buttons["More"].firstMatch.tap()
        let discuss = app.buttons["Discuss"].firstMatch
        XCTAssert(discuss.waitForExistence(timeout: 15))
        picture("card-menu", dark: false)
        discuss.tap()
        XCTAssert(text(app, "About the card").waitForExistence(timeout: 15))
        let field = app.textViews["Message the Librarian"].firstMatch
        let typed = field.waitForExistence(timeout: 5) ? field : app.textFields["Message the Librarian"]
        typed.tap()
        typed.typeText("What did I save on undo?")
        app.buttons["Send"].tap()
        XCTAssert(text(app, "Both say to keep a log.").waitForExistence(timeout: 30))
        let save = app.buttons["Save as a page"].firstMatch
        XCTAssert(save.waitForExistence(timeout: 15))
        picture("chat-answer", dark: false)
    }

    func testWhatTheLibrarianKnowsIsCorrectedAndForgotten() {
        let app = open(["-more", "about"])
        let fact = app.buttons.matching(NSPredicate(format: "label CONTAINS 'a book on urban trees'"))
            .firstMatch
        XCTAssert(fact.waitForExistence(timeout: 60))
        fact.swipeLeft()
        XCTAssert(app.buttons["Forget"].waitForExistence(timeout: 15))
        fact.swipeRight()
        fact.tap()
        XCTAssert(app.navigationBars["Correct"].waitForExistence(timeout: 15))
    }

    func testAnInvitationIsSentAndWithdrawn() {
        let app = open(["-more", "invitations"])
        let field = app.textFields.firstMatch
        XCTAssert(field.waitForExistence(timeout: 60))
        XCTAssertFalse(app.buttons["Send invitation"].isEnabled)
        field.tap()
        field.typeText("lea@example.com")
        app.buttons["Send invitation"].tap()
        let row = text(app, "lea@example.com, Open until")
        XCTAssert(row.waitForExistence(timeout: 15), "the invitation is not in the list")
        XCTAssert(text(app, "You have no invitations left.").exists)
        row.swipeLeft()
        app.buttons["Withdraw"].firstMatch.tap()
        XCTAssert(text(app, "lea@example.com, Withdrawn").waitForExistence(timeout: 15))
        XCTAssert(text(app, "You have 1 invitation left.").exists)
    }

    func testWhatIsKeptOnThePhoneIsRemoved() {
        let app = open(["-more", "phone"])
        let remove = app.buttons["Remove kept files"].firstMatch
        XCTAssert(remove.waitForExistence(timeout: 60))
        // The demo library reads its texts ahead as the app opens.
        let isThere = expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: remove)
        XCTAssertEqual(
            XCTWaiter.wait(for: [isThere], timeout: 60), .completed, "what came is not counted")
        remove.tap()
        XCTAssert(text(app, "Remove what is kept on this").waitForExistence(timeout: 15))
        sleep(1)
        // The button behind the question has the same name, and cannot be pressed now.
        app.buttons.matching(identifier: "Remove kept files").allElementsBoundByIndex
            .first(where: \.isHittable)?.tap()
        XCTAssert(text(app, "Removed.").waitForExistence(timeout: 15))
        XCTAssertFalse(remove.isEnabled)
    }

    func testAnInterestIsAddedAsARow() {
        let app = open(["-more", "librarian"])
        let field = app.descendants(matching: .any)
            .matching(NSPredicate(format: "placeholderValue == 'Add an interest'")).firstMatch
        XCTAssert(field.waitForExistence(timeout: 60))
        field.tap()
        field.typeText("Letterpress\n")
        XCTAssert(app.staticTexts["Letterpress"].waitForExistence(timeout: 15))
        XCTAssert(app.buttons["Save"].exists)
    }

    func testAPageIsFoundByItsName() {
        let app = open(["-place", "librarian", "-librarian", "encyclopedia"])
        let field = app.textFields["Find a page"]
        XCTAssert(field.waitForExistence(timeout: 60))
        // The switch stands where it stands on the Librarian's other places.
        let place = app.segmentedControls.firstMatch.frame.minY
        app.segmentedControls.buttons["Bulletin"].tap()
        XCTAssertEqual(app.segmentedControls.firstMatch.frame.minY, place, accuracy: 1)
        app.segmentedControls.buttons["Encyclopedia"].tap()
        XCTAssert(field.waitForExistence(timeout: 15))
        field.tap()
        field.typeText("Durable")
        XCTAssert(text(app, "Durable Objects").waitForExistence(timeout: 15))
        XCTAssert(app.staticTexts["Recent changes"].waitForNonExistence(timeout: 15))
        app.buttons["Clear"].tap()
        XCTAssert(app.staticTexts["Recent changes"].waitForExistence(timeout: 15))
        // A kind that is chosen is named over its pages, with the way back.
        app.buttons["Kind of page"].tap()
        let concepts = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Concept ('"))
            .firstMatch
        XCTAssert(concepts.waitForExistence(timeout: 15))
        concepts.tap()
        let all = app.buttons["All pages"]
        XCTAssert(all.waitForExistence(timeout: 15))
        picture("encyclopedia-kind", dark: false)
        all.tap()
        XCTAssert(app.staticTexts["Recent changes"].waitForExistence(timeout: 15))
    }

    func testWhatTheLibrarianChangedIsReadAndTakenBack() {
        let app = open(["-place", "librarian"])
        XCTAssert(text(app, "Two of your sources disagree").waitForExistence(timeout: 60))
        let changes = app.buttons["What the Librarian changed"]
        for _ in 0..<12 where !(changes.exists && changes.isHittable) { app.swipeUp() }
        changes.tap()
        XCTAssert(app.navigationBars["Changes"].waitForExistence(timeout: 15))
        let archived = text(app, "Archived “Ten predictions for the browser in 2027”")
        XCTAssert(archived.waitForExistence(timeout: 15))
        sleep(1)
        picture("changes", dark: false)
        // A morning of one page's upkeep is one row, which opens.
        text(app, "10 times").tap()
        XCTAssert(text(app, "Revised “Agent scaffolding” (Planning)").waitForExistence(timeout: 15))
        picture("changes-open", dark: false)
        archived.swipeLeft()
        app.buttons["Undo"].firstMatch.tap()
        XCTAssert(text(app, "Undone: Archived").waitForExistence(timeout: 15))
        picture("changes-undone", dark: false)
    }

    func testAPageShowsItsContentsAndItsRevisions() {
        let app = open(["-place", "librarian", "-librarian", "encyclopedia"])
        let page = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'AI agents'")).firstMatch
        for _ in 0..<6 where !(page.exists && page.isHittable) { app.swipeUp() }
        page.tap()
        let contents = app.buttons["Contents"]
        XCTAssert(contents.waitForExistence(timeout: 60))
        sleep(2)
        contents.tap()
        sleep(1)
        picture("page-contents", dark: false)
        let heading = app.buttons["How they are built"].firstMatch
        XCTAssert(heading.waitForExistence(timeout: 15))
        heading.tap()
        // The title has gone up, so the bar says it.
        XCTAssert(app.navigationBars["AI agents"].waitForExistence(timeout: 15))
        sleep(1)
        picture("page-heading", dark: false)

        app.buttons["Details"].tap()
        let revisions = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Revisions'"))
            .firstMatch
        XCTAssert(text(app, "Your notes").waitForExistence(timeout: 15))
        for _ in 0..<20 where !(revisions.exists && revisions.isHittable) { app.swipeUp() }
        revisions.tap()
        XCTAssert(text(app, "Two sections said the same").waitForExistence(timeout: 15))
        picture("page-revisions", dark: false)
    }

    func testAPageShowsItsSourcesAndTakesAComment() {
        let app = open(["-place", "librarian", "-librarian", "encyclopedia"])
        let page = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Agent scaffolding'"))
            .firstMatch
        XCTAssert(page.waitForExistence(timeout: 60))
        page.tap()
        let source = app.webViews.buttons["Source 2"].firstMatch
        XCTAssert(source.waitForExistence(timeout: 60))
        sleep(2)
        source.tap()
        XCTAssert(app.buttons["Open the item"].waitForExistence(timeout: 15))
        picture("source", dark: false)
        app.buttons["Close"].tap()

        let comment = app.buttons["Comment"].firstMatch
        XCTAssert(comment.waitForExistence(timeout: 15))
        comment.tap()
        let send = app.buttons["Send to the Librarian"]
        XCTAssert(send.waitForExistence(timeout: 15))
        XCTAssertFalse(send.isEnabled)
        let words = "What should the Librarian know or change?"
        let typed = app.textViews[words].exists ? app.textViews[words] : app.textFields[words]
        typed.tap()
        typed.typeText("Is this still true?")
        picture("comment", dark: false)
        send.tap()
        let comments = app.buttons["2 comments"]
        XCTAssert(comments.waitForExistence(timeout: 15))
        comments.tap()
        XCTAssert(text(app, "waiting for the Librarian").waitForExistence(timeout: 15))
        picture("comments", dark: false)
    }

    func testASelectionBecomesAHighlight() {
        let app = open()
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        openArticle(app)
        let words = app.webViews.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", "Researchers seek to leverage")
        ).firstMatch
        XCTAssert(words.waitForExistence(timeout: 60))
        // The article opens where the demo member stopped, and these words are near its start.
        sleep(3)
        for _ in 0..<5 where !words.isHittable { app.webViews.firstMatch.swipeDown() }
        // On the first line, for long enough that a busy Mac's web view sees the press. It can
        // select the word and still show no menu: a tap on the selection then opens it.
        let note = text(app, "Add note")
        let line = words.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.12))
        for _ in 0..<3 where !note.exists {
            line.press(forDuration: 2.5)
            if note.waitForExistence(timeout: 8) { break }
            line.tap()
            _ = note.waitForExistence(timeout: 8)
        }
        picture("selection", dark: false)
        XCTAssert(note.exists, "no Add note over the selection")
        note.tap()
        XCTAssert(app.buttons["Remove highlight"].waitForExistence(timeout: 15))
        picture("highlight", dark: false)
        // Words alone come back with Undo, so nothing is asked first.
        app.buttons["Remove highlight"].tap()
        XCTAssert(text(app, "Highlight removed.").waitForExistence(timeout: 15))
        app.buttons["Undo"].tap()
        app.buttons["Details"].tap()
        let marked = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Researchers'"))
        for _ in 0..<5 where !marked.firstMatch.exists { app.swipeUp() }
        XCTAssert(marked.firstMatch.exists, "the highlight did not come back")
    }

    func testTheBarStepsAsideAndALinkIsSaved() {
        let app = open(["-item", "a1"])
        XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
        let read = app.buttons["Mark as read"]
        XCTAssert(read.waitForExistence(timeout: 15))
        sleep(2)
        let reader = app.webViews.firstMatch
        // A flick down at the top stays in this text.
        reader.swipeDown()
        reader.swipeUp()
        XCTAssert(read.waitForNonExistence(timeout: 15), "the bar stays over the text")
        sleep(1)
        picture("reader-on", dark: false)
        reader.swipeDown()
        XCTAssert(read.waitForExistence(timeout: 15), "the bar did not come back")

        let link = reader.links.firstMatch
        for _ in 0..<6 where !(link.exists && link.isHittable) { reader.swipeUp(velocity: .slow) }
        XCTAssert(link.isHittable, "no link in the text")
        link.press(forDuration: 1.5)
        let save = app.buttons["Save to your library"]
        XCTAssert(save.waitForExistence(timeout: 15), "no menu on the link")
        picture("link", dark: false)
        save.tap()
        XCTAssert(text(app, "Saved to").waitForExistence(timeout: 15))
    }

    func testAPictureIsLookedAtAndCapturedAndWordsAreFound() {
        let app = open(["-item", "e1"])
        let plate = app.webViews.images["Three paths that meet at a round square"]
        XCTAssert(plate.waitForExistence(timeout: 60))
        sleep(2)
        plate.tap()
        XCTAssert(app.buttons["Capture"].waitForExistence(timeout: 15), "the picture did not open")
        let large = app.scrollViews.images["Three paths that meet at a round square"]
        XCTAssert(large.waitForExistence(timeout: 15), "the picture is not there")
        sleep(1)
        picture("picture", dark: false)
        let width = large.frame.width
        large.doubleTap()
        sleep(1)
        XCTAssertGreaterThan(large.frame.width, width * 1.5, "it was not enlarged")
        app.buttons["Capture"].tap()
        XCTAssert(text(app, "Captured. It is in Details.").waitForExistence(timeout: 15))

        app.buttons["More"].tap()
        app.buttons["Find in the text"].tap()
        XCTAssert(app.searchFields.firstMatch.waitForExistence(timeout: 15), "no bar to find with")
        // The bar comes up with the keyboard, and is another one while it moves.
        sleep(2)
        app.searchFields.firstMatch.typeText("pattern")
        sleep(2)
        picture("find", dark: false)
    }

    func testTheIconsMenuOpensWhereItSays() {
        // XCTest waits a minute at each press for the home screen to rest, which it does not while an
        // icon's menu is open.
        executionTimeAllowance = 600
        let app = open()
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        let home = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for (words, sign) in [
            ("Ask the Librarian", "small, replaceable tools"), ("Add a link", "Choose PDFs"),
        ] {
            XCUIDevice.shared.press(.home)
            sleep(2)
            let icon = home.icons["Ink & Wit staging"].firstMatch
            for _ in 0..<3 where !icon.isHittable { home.swipeLeft() }
            icon.press(forDuration: 1.5)
            guard let way = place(of: words, on: home) else {
                return XCTFail("the icon's menu has no “\(words)”. It reads: \(read().map(\.0))")
            }
            way.tap()
            XCTAssert(text(app, sign).waitForExistence(timeout: 30), "“\(words)” led elsewhere")
        }
    }

    /// Where some words stand on the screen. Since iOS 27 the home screen tells a test nothing of an
    /// icon's menu, so they are read from the picture.
    private func place(of words: String, on home: XCUIApplication) -> XCUICoordinate? {
        for _ in 0..<5 {
            if let (_, box) = read().first(where: { $0.0.contains(words) }) {
                return home.coordinate(withNormalizedOffset: CGVector(dx: box.midX, dy: 1 - box.midY))
            }
            sleep(2)
        }
        return nil
    }

    /// The lines on the screen and where they are, of 1, from the bottom left.
    private func read() -> [(String, CGRect)] {
        guard let image = XCUIScreen.main.screenshot().image.cgImage else { return [] }
        let request = VNRecognizeTextRequest()
        request.recognitionLanguages = ["en"]
        try? VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).compactMap { line in
            line.topCandidates(1).first.map { ($0.string, line.boundingBox) }
        }
    }

    func testARegionOfAPageIsCaptured() {
        let app = open(["-item", "p1"])
        XCTAssert(text(app, "A demo page in place").waitForExistence(timeout: 60))
        sleep(3)
        app.buttons["Capture a region"].tap()
        XCTAssert(text(app, "Drag over the part").waitForExistence(timeout: 15))
        let page = app.webViews.firstMatch
        page.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.35)).press(
            forDuration: 0.1,
            thenDragTo: page.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        XCTAssert(text(app, "Captured. It is in Details.").waitForExistence(timeout: 15))
        picture("captured", dark: false)
        app.buttons["Details"].tap()
        // The captures are under the summary, and a list makes a row only when it comes into sight.
        let made = text(app, "Part of a page")
        for _ in 0..<5 where !(made.waitForExistence(timeout: 3) && made.isHittable) { app.swipeUp() }
        XCTAssert(made.exists)
        XCTAssert(text(app, "kept in the demo").waitForExistence(timeout: 30))
        picture("capture", dark: false)
    }

    func testARecordingPlaysFromALineOfItsTranscript() {
        let app = open(["-item", "rec1"])
        let play = app.buttons["Play"]
        XCTAssert(play.waitForExistence(timeout: 60))
        let line = text(app, "When the second colour")
        XCTAssert(line.waitForExistence(timeout: 30))
        sleep(2)
        line.tap()
        XCTAssert(app.buttons["Pause"].waitForExistence(timeout: 30))
        XCTAssert(text(app, "3:3").waitForExistence(timeout: 15))
        app.buttons["Pause"].tap()
        XCTAssert(play.waitForExistence(timeout: 15))
    }

    func testARecordingGoesOnAfterItsPage() {
        let app = open(["-item", "rec1"])
        let line = text(app, "When the second colour")
        XCTAssert(line.waitForExistence(timeout: 60))
        sleep(2)
        line.tap()
        XCTAssert(app.buttons["Pause"].waitForExistence(timeout: 30))
        app.navigationBars.buttons.firstMatch.tap()
        let stop = app.buttons["Stop listening"]
        XCTAssert(stop.waitForExistence(timeout: 15), "it ended with its page")
        XCTAssert(app.buttons["Pause"].exists)
        sleep(1)
        picture("listening", dark: false)
        text(app, " left").tap()
        XCTAssert(line.waitForExistence(timeout: 30), "the bar does not lead to the page")
        XCTAssert(app.buttons["Pause"].waitForExistence(timeout: 15), "it stopped on the way back")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssert(stop.waitForExistence(timeout: 15))
        stop.tap()
        XCTAssert(stop.waitForNonExistence(timeout: 15))
    }

    func testAnArticleIsListenedTo() {
        for dark in [false, true] {
            let app = open(["-item", "a1"], dark: dark)
            XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
            sleep(2)
            app.buttons["More"].tap()
            app.buttons["Listen"].tap()
            XCTAssert(app.buttons["Pause"].waitForExistence(timeout: 30), "nothing is read aloud")
            sleep(1)
            picture("spoken", dark: dark)
            if dark { return app.terminate() }
            app.buttons["On a paragraph"].tap()
            app.navigationBars.buttons.firstMatch.tap()
            let stop = app.buttons["Stop listening"]
            XCTAssert(stop.waitForExistence(timeout: 15), "it ended with its page")
            text(app, " left").tap()
            XCTAssert(app.buttons["On a paragraph"].waitForExistence(timeout: 30))
            XCTAssert(app.buttons["Pause"].exists, "it stopped on the way back")
            app.buttons["Stop listening"].tap()
            XCTAssert(app.buttons["On a paragraph"].waitForNonExistence(timeout: 15))
            app.terminate()
        }
    }

    func testARecordingIsKeptAndStopped() {
        let app = open(["-item", "rec1"])
        XCTAssert(app.buttons["Play"].waitForExistence(timeout: 60))
        picture("recording-panel", dark: false)
        app.buttons["More"].tap()
        app.buttons["Keep on this iPhone"].tap()
        sleep(1)
        app.buttons["More"].tap()
        let stop = app.buttons["Stop the download"]
        XCTAssert(stop.waitForExistence(timeout: 15))
        stop.tap()
        sleep(1)
        app.buttons["More"].tap()
        XCTAssert(app.buttons["Keep on this iPhone"].waitForExistence(timeout: 15))
    }

    func testAnItemIsPutInACollection() {
        let app = open(["-item", "a1"])
        XCTAssert(app.webViews.staticTexts.firstMatch.waitForExistence(timeout: 60))
        app.buttons["More"].tap()
        let choose = app.buttons["Collections…"]
        XCTAssert(choose.waitForExistence(timeout: 15))
        choose.tap()
        let second = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Talk: calm'"))
            .firstMatch
        XCTAssert(second.waitForExistence(timeout: 15))
        XCTAssertFalse(second.isSelected)
        second.tap()
        wait(
            for: [expectation(for: NSPredicate(format: "selected == true"), evaluatedWith: second)],
            timeout: 15)
        picture("item-collections", dark: false)
    }

    func testADraftIsSavedByItself() {
        let app = open(["-more", "desk"])
        let start = app.buttons["New draft"]
        XCTAssert(start.waitForExistence(timeout: 60))
        start.tap()
        let title = "Title of a new draft"
        let field =
            app.textViews[title].waitForExistence(timeout: 5)
            ? app.textViews[title] : app.textFields[title]
        XCTAssert(field.waitForExistence(timeout: 15))
        field.tap()
        field.typeText("On keeping a log")
        picture("new-draft", dark: false)
        app.buttons["Start the draft"].tap()
        let editor =
            app.textViews["Draft"].waitForExistence(timeout: 10)
            ? app.textViews["Draft"] : app.textFields["Draft"]
        XCTAssert(editor.waitForExistence(timeout: 15))
        editor.tap()
        editor.typeText("Undo is what lets me trust it.")
        XCTAssert(text(app, "30 characters").waitForExistence(timeout: 15))
        // Back at once: what was typed is saved when the page is left.
        app.navigationBars["Draft"].buttons.firstMatch.tap()
        XCTAssert(app.navigationBars["Writing desk"].waitForExistence(timeout: 15))
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'On keeping a log'"))
            .firstMatch
        // The drafts are under the pitches, and a list makes a row only when it comes into sight.
        for _ in 0..<6 where !(row.waitForExistence(timeout: 3) && row.isHittable) { app.swipeUp() }
        XCTAssert(row.exists, "no row among \(app.buttons.allElementsBoundByIndex.map(\.label))")
        row.tap()
        XCTAssert(text(app, "30 characters").waitForExistence(timeout: 15))
    }

    func testADraftIsDeletedOnceAsked() {
        let app = open(["-more", "desk"])
        let row = app.buttons.matching(
            NSPredicate(format: "label CONTAINS 'Software that leaves you alone'")
        ).firstMatch
        for _ in 0..<6 where !(row.waitForExistence(timeout: 10) && row.isHittable) {
            app.swipeUp(velocity: .slow)
        }
        row.swipeLeft()
        app.buttons["Delete"].firstMatch.tap()
        XCTAssert(app.alerts.buttons["Cancel"].waitForExistence(timeout: 15))
        app.alerts.buttons["Cancel"].tap()
        XCTAssert(row.exists, "the row went before the question was answered")
        row.swipeLeft()
        app.buttons["Delete"].firstMatch.tap()
        XCTAssert(app.alerts.buttons["Delete draft"].waitForExistence(timeout: 15))
        app.alerts.buttons["Delete draft"].tap()
        XCTAssert(row.waitForNonExistence(timeout: 15))
    }

    func testACollectionIsMadeRenamedAndRemovedInTheList() {
        let app = open(["-more", "collections"])
        let new = app.buttons["New Collection"]
        XCTAssert(new.waitForExistence(timeout: 60))
        new.tap()
        let create = app.alerts.buttons["Create"]
        XCTAssert(create.waitForExistence(timeout: 15))
        XCTAssertFalse(create.isEnabled, "one without a name can be made")
        app.alerts.textFields.firstMatch.typeText("Urban trees")
        XCTAssert(create.isEnabled)
        create.tap()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Urban trees'")).firstMatch
        XCTAssert(row.waitForExistence(timeout: 15))

        row.press(forDuration: 1.5)
        XCTAssert(app.buttons["Rename…"].waitForExistence(timeout: 15))
        picture("collection-menu", dark: false)
        app.buttons["Rename…"].tap()
        XCTAssert(app.alerts.buttons["Rename"].waitForExistence(timeout: 15))
        app.alerts.textFields.firstMatch.typeText(" and shade")
        app.alerts.buttons["Rename"].tap()
        let renamed = app.buttons.matching(
            NSPredicate(format: "label BEGINSWITH 'Urban trees and shade'")
        ).firstMatch
        XCTAssert(renamed.waitForExistence(timeout: 15))

        renamed.swipeLeft()
        app.buttons["Remove"].firstMatch.tap()
        XCTAssert(app.alerts.buttons["Remove Collection"].waitForExistence(timeout: 15))
        app.alerts.buttons["Remove Collection"].tap()
        XCTAssert(renamed.waitForNonExistence(timeout: 15))
    }

    func testAWrongAddressIsSaidAndCleared() {
        let app = open()
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        app.buttons["Add"].tap()
        let field = app.textFields["Paste a link"]
        XCTAssert(field.waitForExistence(timeout: 15))
        field.typeText("trees\n")
        XCTAssert(text(app, "That is not a web address.").waitForExistence(timeout: 15))
        picture("add-refused", dark: false)
        app.buttons["Clear"].tap()
        XCTAssert(text(app, "That is not a web address.").waitForNonExistence(timeout: 15))
        field.typeText("example.org/trees\n")
        XCTAssert(text(app, "Saved to").waitForExistence(timeout: 15))
    }

    /// Several links, each with what Save does with it, and one of them changed (#719).
    func testSeveralLinksAreAddedWithOnePress() {
        let app = open()
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        app.buttons["Add"].tap()
        let field = app.textFields["Paste a link"]
        XCTAssert(field.waitForExistence(timeout: 15))
        field.typeText("https://notes.example/feed.xml")
        XCTAssert(text(app, "Field Notes on Software").waitForExistence(timeout: 15))
        picture("add-link", dark: false)
        field.typeText(" https://github.com/acme/tool https://example.com/trees")
        XCTAssert(text(app, "Repository").waitForExistence(timeout: 15))
        app.swipeUp()
        let article = app.buttons.matching(NSPredicate(format: "label CONTAINS 'example.com/trees'"))
            .firstMatch
        XCTAssert(article.waitForExistence(timeout: 15))
        sleep(1)
        picture("add-links", dark: false)
        article.tap()
        app.buttons["Reference"].firstMatch.tap()
        app.buttons["Save 3 links"].tap()
        XCTAssert(text(app, "Subscribed to").waitForExistence(timeout: 15))
    }

    /// Feeds looked through by words, and what is under an entry marked as read and back (#722).
    func testFeedsAreSearchedAndMarkedFromAnEntryDown() {
        let app = open(["-place", "periodicals"])
        let first = app.cells.containing(NSPredicate(format: "label CONTAINS 'Prompt injection'")).firstMatch
        XCTAssert(first.waitForExistence(timeout: 60))
        first.press(forDuration: 1.5)
        XCTAssert(app.buttons["Mark older as read"].waitForExistence(timeout: 15))
        sleep(1)
        picture("periodicals-older", dark: false)
        app.buttons["Mark older as read"].tap()
        XCTAssert(text(app, "as read.").waitForExistence(timeout: 15))
        app.buttons["Undo"].tap()
        XCTAssert(text(app, "as read.").waitForNonExistence(timeout: 15))

        let field = app.searchFields.firstMatch
        if !field.exists || !field.isHittable { app.collectionViews.firstMatch.swipeDown() }
        XCTAssert(field.waitForExistence(timeout: 15), "nowhere to type")
        field.tap()
        field.typeText("injection")
        XCTAssert(text(app, "Prompt injection").waitForExistence(timeout: 15))
        sleep(1)
        picture("periodicals-searched", dark: false)
        field.typeText("zzz")
        XCTAssert(text(app, "No Results").waitForExistence(timeout: 15))
    }

    /// A list of one kind, the oldest first, and back to all of it (#721).
    func testAListIsHeldToOneKind() {
        let app = open()
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        app.buttons["List options"].tap()
        XCTAssert(app.buttons["Oldest first"].waitForExistence(timeout: 15))
        sleep(1)
        picture("reading-options", dark: false)
        app.buttons["Oldest first"].tap()
        XCTAssert(text(app, "Oldest first").waitForExistence(timeout: 15))
        app.buttons["List options"].tap()
        let kind = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Kind'")).firstMatch
        XCTAssert(kind.waitForExistence(timeout: 15))
        kind.tap()
        app.buttons["Videos"].tap()
        XCTAssert(text(app, "Filtered by: Videos · Oldest first").waitForExistence(timeout: 15))
        XCTAssertFalse(app.staticTexts["Up next"].exists, "what is up next is of every kind")
        sleep(1)
        picture("reading-filtered", dark: false)
        app.buttons["Clear the filter"].tap()
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 15))
    }

    /// A search held to a Topic and to one kind of result, which its list says (#720).
    func testASearchIsNarrowedToATopicAndAKind() {
        let app = open(["-place", "search"])
        let field = app.searchFields.firstMatch
        XCTAssert(field.waitForExistence(timeout: 60))
        field.tap()
        field.typeText("machine")
        let offer = app.buttons["Only Machine learning"]
        XCTAssert(offer.waitForExistence(timeout: 15))
        picture("search-offer", dark: false)
        offer.tap()
        XCTAssert(text(app, "Filtered by: Machine learning").waitForExistence(timeout: 15))
        field.typeText("agents")
        let highlights = app.buttons["Highlights"].firstMatch
        XCTAssert(highlights.waitForExistence(timeout: 15))
        highlights.tap()
        XCTAssert(text(app, "Filtered by: Highlights, Machine learning").waitForExistence(timeout: 15))
        sleep(2)
        picture("search-narrowed", dark: false)
        app.buttons["Clear the filter"].tap()
        XCTAssert(text(app, "Filtered by").waitForNonExistence(timeout: 15))
    }

    func testWhatIsFoundHasItsMenuAndGoesWhenDeleted() {
        let app = open(["-place", "search", "-search", "agents"])
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'undo button'")).firstMatch
        XCTAssert(row.waitForExistence(timeout: 60))
        row.press(forDuration: 1.5)
        XCTAssert(app.buttons["Delete"].waitForExistence(timeout: 15), "no menu on a result")
        app.buttons["Delete"].tap()
        XCTAssert(row.waitForNonExistence(timeout: 15))
        app.buttons["Undo"].tap()
        XCTAssert(row.waitForExistence(timeout: 15))
    }

    func testASettingIsSavedOrGivenUp() {
        let app = open(["-more", "librarian"])
        let recall = app.switches.firstMatch
        XCTAssert(recall.waitForExistence(timeout: 60))
        XCTAssertFalse(app.buttons["Save"].exists)
        recall.switches.firstMatch.exists ? recall.switches.firstMatch.tap() : recall.tap()
        XCTAssert(app.buttons["Cancel"].waitForExistence(timeout: 15))
        app.buttons["Save"].tap()
        XCTAssert(text(app, "Saved.").waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["Cancel"].exists)
    }

    /// The real share sheet, from this app: nobody is signed in, and it says so.
    func testTheShareSheetHoldsTheApp() {
        let app = open()
        XCTAssert(app.staticTexts["Up next"].waitForExistence(timeout: 60))
        let rows = app.cells.containing(NSPredicate(format: "label CONTAINS %@", article))
        rows.element(boundBy: rows.count - 1).press(forDuration: 1.5)
        let share = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Share'")).firstMatch
        XCTAssert(
            share.waitForExistence(timeout: 15),
            "no Share among \(app.buttons.allElementsBoundByIndex.map(\.label))")
        share.tap()
        let ours = text(app, "Ink & Wit staging")
        XCTAssert(
            ours.waitForExistence(timeout: 30),
            "not in the share sheet, which holds \(app.cells.allElementsBoundByIndex.map(\.label))")
        ours.tap()
        let said = text(app, "sign in first")
        XCTAssert(said.waitForExistence(timeout: 30), "the share sheet's page says nothing")
        picture("share-signed-out", dark: false)
    }
}
