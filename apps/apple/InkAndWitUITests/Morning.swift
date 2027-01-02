import Foundation
import XCTest

extension XCUIApplication {
    /// The demo library's times are moved to now, and its clock stands at the morning. So it is
    /// morning for the app whenever the tests run: a log of one morning is then never cut in two
    /// by midnight, and a picture says the same hours by night as by day.
    func wakesInTheMorning() {
        let hour = Int(Date.now.timeIntervalSince1970 / 3600) % 24
        let ahead = hour < 23 ? 10 - hour : 11
        // These names count the other way: "Etc/GMT-10" is ten hours ahead.
        launchEnvironment["TZ"] = ahead == 0 ? "Etc/GMT" : "Etc/GMT\(ahead > 0 ? "-" : "+")\(abs(ahead))"
    }
}
