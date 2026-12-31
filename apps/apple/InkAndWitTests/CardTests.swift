import Foundation
import Testing

@testable import InkAndWit

struct CardTests {
    private let card = MembershipCard(
        name: "Ada", memberSince: 1_796_000_000_000, memberNumber: 7, items: 1, highlights: 2,
        pages: 3)

    @Test func theNumberIsTheYearAndThePlace() {
        #expect(Codabar.digits(of: card) == "2202600007")
    }

    @Test func theBarcodeIsCodabar() {
        // The start A alone and the stop B: 0011010, a gap, 0101001.
        let bars = Codabar(digits: "").bars
        #expect(bars.map { $0.x } == [0, 2, 8, 12, 14, 18, 22, 24])
        #expect(bars.map { $0.width } == [1, 3, 1, 1, 1, 1, 1, 3])
        // Four bars for each character, the start and the stop among them.
        #expect(Codabar(digits: "2202600007").bars.count == 48)
    }

    @Test func theMarkIsAnOutlineWithTwoHoles() {
        #expect(Mark.rings.count == 3)
        #expect(Mark.rings.allSatisfy { $0.count > 10 })
        let box = Mark().path(in: CGRect(x: 0, y: 0, width: 64, height: 64)).boundingRect
        #expect(CGRect(x: 8, y: 8, width: 48, height: 48).contains(box))
    }

    @Test func theCardSettlesOnTheSideItWasTurnedTo() {
        let light = CardLight()
        var now = Date(timeIntervalSinceReferenceDate: 1000)
        #expect(!light.step(to: now, isBack: false).isBack)
        var pose = CardPose()
        for _ in 0..<180 {
            now += 1.0 / 60
            pose = light.step(to: now, isBack: true)
        }
        #expect(abs(pose.angle - 180) < 1)
        #expect(pose.isBack)
        #expect(pose.reach <= 1)
    }
}
