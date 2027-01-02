import CoreMotion
import SwiftUI

/// The membership card (decision 1127), the web app's own (decisions 390 to 392) drawn natively: a
/// printed card with a foil on it, which tilts and catches the light as the phone is turned. Pressing
/// it turns it over. Sizes are in `u`, a hundredth of the card's width, so all of it scales with it.
struct HoloCard: View {
    let card: MembershipCard

    @Environment(\.accessibilityReduceMotion) private var isReduced
    @Environment(\.scenePhase) private var phase
    @State private var light = CardLight()
    @State private var isBack = false

    /// The pictures of the tests: the card tilted, and still.
    private var isPosed: Bool {
        #if DEBUG
            UserDefaults.standard.bool(forKey: "still")
        #else
            false
        #endif
    }

    var body: some View {
        Button {
            isBack.toggle()
        } label: {
            TimelineView(.animation(paused: isReduced || isPosed || phase != .active)) { time in
                CardInLight(card: card, pose: pose(at: time.date))
            }
        }
        .buttonStyle(CardButton())
        .aspectRatio(CardInLight.shape, contentMode: .fit)
        .frame(maxWidth: 460)
        .sensoryFeedback(.impact(weight: .medium), trigger: isBack)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isBack ? CardBack.words : CardFront.words(of: card))
        .accessibilityHint("Turns the card over")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { isBack.toggle() }
        .onAppear { if !isReduced, !isPosed { light.start() } }
        .onDisappear { light.stop() }
        .onChange(of: phase) {
            if phase == .active, !isReduced, !isPosed { light.start() } else { light.stop() }
        }
    }

    private func pose(at date: Date) -> CardPose {
        guard isReduced || isPosed else { return light.step(to: date, isBack: isBack) }
        return CardPose(x: 0.4, y: -0.3, angle: isBack ? 180 : 0, isFlat: isReduced)
    }
}

extension MembershipCard {
    /// The card before it is anybody's, for the page where one signs in. Members count from 1.
    static let blank = MembershipCard(
        name: String(localized: "Your name"), memberSince: Date.now.timeIntervalSince1970 * 1000,
        memberNumber: 0,
        items: 0, highlights: 0, pages: 0)
    var isBlank: Bool { memberNumber == 0 }
}

extension View {
    /// Room for the tilt and for the second ink behind it.
    func cardRoom() -> some View {
        padding(.top, 8).padding(.bottom, 16).padding(.trailing, 6)
    }
}

/// A press moves nothing by itself: the card's turn is the answer.
private struct CardButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.contentShape(.rect)
    }
}

// MARK: The light

/// Where the light falls, from -1 to 1 each way, and how far the card is turned over, in degrees.
struct CardPose: Equatable {
    var x = 0.0
    var y = 0.0
    var angle = 0.0
    var isFlat = false

    /// How far from the middle the light is, 0 to 1.
    var reach: Double { min(1, hypot(x, y)) }
    var isBack: Bool { cos(angle * .pi / 180) < 0 }
}

/// Follows the phone's tilt, frame by frame. The way the phone is held is the card face on, and it is
/// learned again within seconds, so lying in bed or standing in a train makes no difference.
final class CardLight {
    private lazy var motion = CMMotionManager()
    private var pose = CardPose()
    private var speed = 0.0
    private var last: Date?
    private var rest: (side: Double, lean: Double)?

    func start() {
        guard motion.isDeviceMotionAvailable, !motion.isDeviceMotionActive else { return }
        motion.deviceMotionUpdateInterval = 1 / 60
        motion.startDeviceMotionUpdates()
    }

    func stop() {
        motion.stopDeviceMotionUpdates()
        rest = nil
        last = nil
    }

    func step(to date: Date, isBack: Bool) -> CardPose {
        let passed = min(max(date.timeIntervalSince(last ?? date), 0), 0.05)
        last = date
        var target = tilt(after: passed)
        // Left alone, the card turns slowly in the light, so the foil is never still.
        let idle = 1 - min(1, hypot(target.x, target.y) * 2)
        let time = date.timeIntervalSinceReferenceDate
        target.x += sin(time / 2.6) * 0.45 * idle
        target.y += cos(time / 3.4) * 0.3 * idle
        let follow = 1 - pow(0.91, passed * 60)
        pose.x += (target.x - pose.x) * follow
        pose.y += (target.y - pose.y) * follow
        // A spring, a little loose: the card swings past and settles.
        for _ in 0..<2 {
            speed += ((isBack ? 180 : 0) - pose.angle) * 60 * passed / 2 - speed * 9 * passed / 2
            pose.angle += speed * passed / 2
        }
        return pose
    }

    private func tilt(after passed: Double) -> (x: Double, y: Double) {
        guard let pull = motion.deviceMotion?.gravity else { return (0, 0) }
        // Gravity along the screen's own axes, whichever way the phone is held.
        var right = pull.x
        var up = pull.y
        switch Self.orientation {
        case .landscapeLeft: (right, up) = (pull.y, -pull.x)
        case .landscapeRight: (right, up) = (-pull.y, pull.x)
        default: break
        }
        let side = asin(min(1, max(-1, right))) * 180 / .pi
        let lean = atan2(-up, -pull.z) * 180 / .pi
        var rest = self.rest ?? (side: side, lean: lean)
        let learned = 1 - exp(-passed / 4)
        rest.side += (side - rest.side) * learned
        rest.lean += (lean - rest.lean) * learned
        self.rest = rest
        let clamp = { (degrees: Double) in max(-1, min(1, degrees / 18)) }
        return (clamp(side - rest.side), clamp(lean - rest.lean))
    }

    private static var orientation: UIInterfaceOrientation {
        UIApplication.shared.connectedScenes.lazy.compactMap { $0 as? UIWindowScene }.first?
            .effectiveGeometry.interfaceOrientation ?? .portrait
    }
}

// MARK: The card

private struct CardInLight: View {
    static let shape: CGFloat = 1.586

    let card: MembershipCard
    let pose: CardPose

    var body: some View {
        GeometryReader { room in
            let u = room.size.width / 100
            let isBack = pose.isBack
            Group {
                if isBack {
                    CardBack(card: card, pose: pose, u: u)
                } else {
                    CardFront(card: card, pose: pose, u: u)
                }
            }
            .frame(width: room.size.width, height: room.size.height)
            .rotation3DEffect(
                .degrees(pose.angle + (isBack ? 180 : 0)), axis: (0, 1, 0), perspective: 0.35
            )
            .rotation3DEffect(
                .degrees(pose.isFlat ? 0 : pose.x * 14), axis: (0, 1, 0), perspective: 0.35
            )
            .rotation3DEffect(
                .degrees(pose.isFlat ? 0 : pose.y * -11), axis: (1, 0, 0), perspective: 0.35
            )
            // Lifted off the table while it turns.
            .scaleEffect(1 + abs(sin(pose.angle * .pi / 180)) * 0.07)
        }
    }
}

/// One side: the plate in halftone with its drawing, the foil, what is printed on that, and over it
/// the glare and the grain. The pink second ink lies behind, and slides against the tilt.
private struct CardFace<Art: View, Print: View>: View {
    let pose: CardPose
    let u: Double
    let foil: Double
    /// What lies under the foil, and what is printed over it: words are not read through its dots.
    @ViewBuilder let art: Art
    @ViewBuilder let print: Print

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 4.2 * u)
        ZStack {
            Ink.plate.color
            Dots(pitch: 7, radius: 1.2).fill(.white.opacity(0.2))
            art
            Foil(pose: pose).opacity(foil)
            print
            Glare(pose: pose)
            Image(decorative: Grain.image, scale: 2).resizable(resizingMode: .tile)
                .blendMode(.softLight).opacity(0.5)
        }
        .compositingGroup()
        .clipShape(shape)
        .overlay(shape.strokeBorder(Ink.inkLine, lineWidth: 2))
        .background {
            shape.fill(Ink.pink).offset(x: 6 - pose.x * 6, y: 6 - pose.y * 6)
        }
    }
}

private struct CardFront: View {
    let card: MembershipCard
    let pose: CardPose
    let u: Double

    @Environment(\.colorScheme) private var scheme

    private var since: Date { Date(timeIntervalSince1970: card.memberSince / 1000) }

    static func words(of card: MembershipCard) -> String {
        if card.isBlank { return String(localized: "Membership card of Ink & Wit, with room for your name.") }
        let since = Date(timeIntervalSince1970: card.memberSince / 1000)
        let number = card.memberNumber.formatted(.number.grouping(.never))
        return [
            String(localized: "Membership card of \(card.name)."),
            String(
                localized: "Member since \(since.formatted(.dateTime.month(.wide).year())), number \(number)."
            ),
            String(
                localized:
                    "Items: \(card.items). Highlights: \(card.highlights). Encyclopedia pages: \(card.pages)."
            ),
        ].joined(separator: " ")
    }

    var body: some View {
        CardFace(pose: pose, u: u, foil: 0.55 + pose.reach * 0.45) {
            ZStack(alignment: .topLeading) {
                // The mark again, large, overprinted and bleeding off the edge.
                Mark().fill(Ink.pink)
                    .frame(width: 66 * u, height: 66 * u)
                    .rotationEffect(.degrees(-8))
                    // On the dark plate multiplying pink would vanish.
                    .blendMode(scheme == .dark ? .normal : .multiply)
                    .opacity(scheme == .dark ? 0.4 : 1)
                    .position(x: (79 - pose.x * 1.6) * u, y: (46.4 - pose.y * 1.6) * u)
            }
        } print: {
            Seal(year: Calendar.current.component(.year, from: since), pose: pose)
                .frame(width: 20 * u, height: 20 * u)
                .position(x: 84 * u, y: 27 * u)
            printed
                .padding(EdgeInsets(top: 5.4 * u, leading: 6 * u, bottom: 5 * u, trailing: 6 * u))
        }
    }

    private var printed: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 2.2 * u) {
                // The one drawn for the night, white over pink.
                Image("Wordmark").resizable().scaledToFit().frame(height: 5 * u)
                    .environment(\.colorScheme, .dark)
                Spacer(minLength: 0)
                small(String(localized: "Membership card"))
            }
            Spacer(minLength: 0)
            Text(card.name)
                .font(.printed(.extraBold, 8.8 * u))
                .tracking(-0.3 * u)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                .shadow(
                    color: Ink.pink.color, radius: 0, x: (0.9 + pose.x * 0.6) * u,
                    y: (0.6 + pose.y * 0.6) * u
                )
                .frame(maxWidth: 66 * u, alignment: .leading)
            if card.isBlank { admission } else { counts }
        }
        .foregroundStyle(Ink.onPlate)
    }

    private var admission: some View {
        Text("Admits the bearer to every shelf.")
            .font(.printed(.semiBold, max(8.5, 3.4 * u)))
            .lineLimit(1)
            .padding(.top, 1 * u)
    }

    private var counts: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6 * u) {
                fact(
                    since.formatted(.dateTime.month(.abbreviated).year()), String(localized: "Member since"),
                    3.8)
                fact(String(format: "%05d", card.memberNumber), String(localized: "No."), 3.8)
            }
            .padding(.top, 1.4 * u)
            Rectangle().fill(Ink.onPlate).frame(height: 1).padding(.vertical, 2.2 * u)
            HStack(spacing: 4.5 * u) {
                fact(card.items.formatted(), String(localized: "Items"), 6.4)
                fact(card.highlights.formatted(), String(localized: "Highlights"), 6.4)
                fact(card.pages.formatted(), String(localized: "Pages"), 6.4)
            }
        }
    }

    private func fact(_ value: String, _ words: String, _ size: Double) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(value).font(.printed(.extraBold, size * u)).monospacedDigit()
            small(words)
        }
        .lineLimit(1)
    }

    private func small(_ words: String) -> some View {
        Text(words.uppercased(with: .current)).font(.printed(.bold, max(8.5, 2.1 * u))).tracking(0.28 * u)
            .lineLimit(1)
            .fixedSize()
            // The plate's own blue around small words, where the foil under them is brightest.
            .shadow(color: Ink.plate.color, radius: 0.5 * u)
            .shadow(color: Ink.plate.color, radius: 0.5 * u)
    }
}

private struct CardBack: View {
    let card: MembershipCard
    let pose: CardPose
    let u: Double

    static let terms = [
        String(localized: "Borrowing privileges: unlimited."), String(localized: "Late fees: none, ever."),
        String(localized: "Admits the bearer to every shelf, the Encyclopedia and the Librarian’s desk."),
        String(localized: "Understanding is not transferable."),
    ]
    static var words: String {
        ([String(localized: "Back of your membership card.")] + terms).joined(separator: " ")
    }

    var body: some View {
        let digits = Codabar.digits(of: card)
        CardFace(pose: pose, u: u, foil: 0.2 + pose.reach * 0.35) {
            VStack(alignment: .leading, spacing: 0) {
                Rectangle().fill(CardInk.stripe)
                    .overlay {
                        LinearGradient(
                            colors: [.clear, .white.opacity(0.08 + pose.reach * 0.12), .clear],
                            startPoint: .top, endPoint: .bottom)
                    }
                    .frame(height: Self.stripe * u)
                    .padding(.top, Self.above * u)
                Spacer(minLength: 0)
            }
        } print: {
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 1.6 * u) {
                    HStack(alignment: .top, spacing: 3 * u) {
                        VStack(alignment: .leading, spacing: 1.6 * u) {
                            signature
                            VStack(alignment: .leading, spacing: 0.3 * u) {
                                ForEach(Self.terms, id: \.self) { term in
                                    Text(term).fixedSize(horizontal: false, vertical: true)
                                }
                            }
                            .font(.printed(.semiBold, max(8.5, 2.2 * u)))
                            .foregroundStyle(Ink.onPlate)
                        }
                        sticker
                    }
                    Spacer(minLength: 0)
                    HStack(spacing: 2.4 * u) {
                        Codabar(digits: digits).fill(CardInk.ink).frame(height: 6.4 * u)
                        Text("\(digits.prefix(1)) \(digits.dropFirst().prefix(4)) \(digits.dropFirst(5))")
                            .font(.system(size: 2.7 * u, weight: .bold, design: .monospaced))
                            .foregroundStyle(CardInk.ink)
                            .fixedSize()
                    }
                    .padding(.horizontal, 2.4 * u)
                    .padding(.vertical, 1.4 * u)
                    .background(CardInk.paper, in: .rect(cornerRadius: u))
                }
                .padding(.horizontal, 6 * u)
                .padding(.bottom, 5 * u)
            }
            .padding(.top, (Self.above + Self.stripe + 2.6) * u)
        }
    }

    /// The magnetic stripe, and the room over it.
    private static let stripe = 10.7
    private static let above = 4.6

    private var signature: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("SIGNATURE OF MEMBER").font(.printed(.bold, max(7, 1.6 * u))).tracking(0.22 * u)
            Text(card.name).font(.custom("Spectral-Italic", fixedSize: 5.2 * u)).lineLimit(1)
        }
        .foregroundStyle(CardInk.signed)
        .padding(.horizontal, 2 * u)
        .padding(.vertical, 0.8 * u)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CardInk.paper, in: .rect(cornerRadius: u))
    }

    private var sticker: some View {
        let shape = RoundedRectangle(cornerRadius: 2 * u)
        return
            shape
            .fill(
                LinearGradient(
                    colors: CardInk.foil + CardInk.foil.dropFirst(),
                    startPoint: UnitPoint(x: -0.8 - pose.x * 0.8, y: -0.6 - pose.y * 0.8),
                    endPoint: UnitPoint(x: 1.8 - pose.x * 0.8, y: 1.2 - pose.y * 0.8))
            )
            .overlay(shape.strokeBorder(.white.opacity(0.5), lineWidth: 0.4 * u))
            .overlay(Mark().fill(CardInk.ink).padding(2.4 * u))
            .frame(width: 15 * u, height: 15 * u)
    }
}

// MARK: What the light does

/// The rainbow, seen through the halftone's dots and brightest where the light falls.
private struct Foil: View {
    let pose: CardPose

    var body: some View {
        GeometryReader { room in
            let far = hypot(room.size.width, room.size.height)
            LinearGradient(
                stops: Self.stops,
                startPoint: UnitPoint(x: -1 - pose.x * 0.9, y: -0.3 - pose.y * 0.6),
                endPoint: UnitPoint(x: 2 - pose.x * 0.9, y: 1.3 - pose.y * 0.6)
            )
            .mask {
                Dots(pitch: 5, radius: 1.5)
                    .fill(
                        RadialGradient(
                            stops: [
                                .init(color: .black, location: 0),
                                .init(color: .black.opacity(0.3), location: 0.45),
                                .init(color: .clear, location: 0.8),
                            ],
                            center: UnitPoint(x: 0.5 + pose.x * 0.5, y: 0.5 + pose.y * 0.5),
                            startRadius: 0, endRadius: far))
            }
        }
        .blendMode(.colorDodge)
    }

    /// The foil's colours three times over.
    private static let stops: [Gradient.Stop] = {
        let colors = [0, 1, 2].flatMap { _ in CardInk.foil.dropLast() } + CardInk.foil.prefix(1)
        return colors.enumerated().map {
            Gradient.Stop(color: $1, location: Double($0) / Double(colors.count - 1))
        }
    }()
}

/// The shine: a bright spot, and a band of colour across the card.
private struct Glare: View {
    let pose: CardPose

    var body: some View {
        GeometryReader { room in
            let far = hypot(room.size.width, room.size.height)
            let slide = pose.x * 0.25
            ZStack {
                LinearGradient(
                    stops: [
                        .init(color: .clear, location: 0.3 + slide),
                        .init(color: CardInk.foil[0].opacity(0.35), location: 0.4 + slide),
                        .init(color: CardInk.foil[2].opacity(0.3), location: 0.48 + slide),
                        .init(color: CardInk.foil[3].opacity(0.35), location: 0.56 + slide),
                        .init(color: .clear, location: 0.66 + slide),
                    ],
                    startPoint: UnitPoint(x: 0, y: 0.1), endPoint: UnitPoint(x: 1, y: 0.9))
                RadialGradient(
                    stops: [
                        .init(color: .white.opacity(0.6), location: 0),
                        .init(color: .white.opacity(0.14), location: 0.28),
                        .init(color: .clear, location: 0.6),
                    ],
                    center: UnitPoint(x: 0.5 + pose.x * 0.55, y: 0.5 + pose.y * 0.55),
                    startRadius: 0, endRadius: far)
            }
        }
        .opacity(0.45 + pose.reach * 0.55)
        .blendMode(.overlay)
    }
}

/// A disc of foil with the plate's ink printed on it, its words running round the edge.
private struct Seal: View {
    let year: Int
    let pose: CardPose

    var body: some View {
        ZStack {
            Circle().fill(
                AngularGradient(
                    colors: CardInk.foil, center: .center, angle: .degrees(pose.x * 160 - 70)))
            Circle().strokeBorder(.white.opacity(0.55), lineWidth: 1.5)
            SealWords(words: "MEMBER IN GOOD STANDING · EST. \(String(year)) · READ WIDELY · ")
            GeometryReader { room in
                Mark().fill(CardInk.ink).padding(room.size.width * 0.26)
            }
        }
        .rotationEffect(.degrees(pose.y * 25))
    }
}

private struct SealWords: View {
    let words: String

    var body: some View {
        Canvas { context, size in
            let radius = size.width * 0.41
            let font = Font.printed(.extraBold, size.width * 0.09)
            let letters = words.map {
                context.resolve(Text(String($0)).font(font).foregroundStyle(CardInk.ink))
            }
            let widths = letters.map { $0.measure(in: size).width }
            let round = 2 * Double.pi * radius
            let gap = (round - widths.reduce(0, +)) / Double(max(1, letters.count))
            var place = 0.0
            for (letter, width) in zip(letters, widths) {
                var turned = context
                turned.translateBy(x: size.width / 2, y: size.height / 2)
                turned.rotate(by: .radians((place + width / 2) / radius - .pi / 2))
                turned.draw(letter, at: CGPoint(x: 0, y: -radius), anchor: .center)
                place += width + gap
            }
        }
    }
}

// MARK: What it is printed with

/// The card's own inks: the foil is no colour of the app's (decision 391).
private nonisolated enum CardInk {
    static let foil = [0xFF7FB6, 0xFFD36E, 0x8EF0C6, 0x78B8FF, 0xC48BFF, 0xFF7FB6]
        .map { color($0) }
    static let ink = color(0x10163A)
    static let stripe = color(0x0B0F2A)
    static let paper = color(0xFAFAFA)
    static let signed = color(0x1A2F80)

    private static func color(_ hex: Int) -> Color {
        Color(
            red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255)
    }
}

extension Font {
    /// Print keeps its size: what the card says is read aloud, and is on the pages it counts.
    fileprivate static func printed(_ weight: DisplayWeight, _ size: Double) -> Font {
        .custom(weight.rawValue, fixedSize: size)
    }
}

/// The app's mark, the wordmark's ampersand (decision 1300), as `scripts/icons.ts` draws it.
nonisolated struct Mark: Shape {
    /// Its outline and its holes, each a ring of points in a square of 64 by 64.
    static let rings: [[CGPoint]] = MARK.split(separator: "Z").map { ring in
        ring.split { $0 == "M" || $0 == "L" }.compactMap { point in
            let numbers = point.split(separator: " ").compactMap { Double($0) }
            return numbers.count == 2 ? CGPoint(x: numbers[0], y: numbers[1]) : nil
        }
    }

    func path(in rect: CGRect) -> Path {
        var path = Path()
        for ring in Self.rings {
            path.addLines(ring)
            path.closeSubpath()
        }
        let scale = min(rect.width, rect.height) / 64
        return path.applying(
            CGAffineTransform(translationX: rect.minX, y: rect.minY).scaledBy(x: scale, y: scale))
    }
}

private nonisolated struct Dots: Shape {
    let pitch: Double
    let radius: Double

    func path(in rect: CGRect) -> Path {
        var path = Path()
        for y in stride(from: pitch / 2, to: rect.height, by: pitch) {
            for x in stride(from: pitch / 2, to: rect.width, by: pitch) {
                path.addEllipse(
                    in: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2))
            }
        }
        return path
    }
}

/// Codabar, the barcode library cards have used for decades: 4 bars and 3 spaces, 1 is wide.
nonisolated struct Codabar: Shape {
    let digits: String

    private static let codes: [Character: String] = [
        "0": "0000011", "1": "0000110", "2": "0001001", "3": "1100000", "4": "0010010",
        "5": "1000010", "6": "0100001", "7": "0100100", "8": "0110000", "9": "1001000",
        "A": "0011010", "B": "0101001",
    ]

    /// The number as printed: 2, the year the member joined and their place among the members.
    static func digits(of card: MembershipCard) -> String {
        let since = Date(timeIntervalSince1970: card.memberSince / 1000)
        let year = Calendar.current.component(.year, from: since)
        return "2\(year)" + String(format: "%05d", card.memberNumber)
    }

    /// Where each bar starts and how wide it is, between the start A and the stop B.
    var bars: [(x: Double, width: Double)] {
        var bars: [(x: Double, width: Double)] = []
        var x = 0.0
        for character in "A\(digits)B" {
            for (place, bit) in (Self.codes[character] ?? "").enumerated() {
                let width = bit == "1" ? 3.0 : 1.0
                if place.isMultiple(of: 2) { bars.append((x, width)) }
                x += width
            }
            x += 1
        }
        return bars
    }

    func path(in rect: CGRect) -> Path {
        let bars = bars
        guard let last = bars.last else { return Path() }
        let scale = rect.width / (last.x + last.width)
        var path = Path()
        for bar in bars {
            path.addRect(
                CGRect(
                    x: rect.minX + bar.x * scale, y: rect.minY, width: bar.width * scale,
                    height: rect.height))
        }
        return path
    }
}

/// Riso grain: grey noise, the same each time, which lightens and darkens the inks a little.
private enum Grain {
    static let image: CGImage = {
        let side = 240
        var seed: UInt64 = 0x9E37_79B9_7F4A_7C15
        let bytes = (0..<side * side).map { _ in
            seed ^= seed << 13
            seed ^= seed >> 7
            seed ^= seed << 17
            return UInt8(48 + seed % 160)
        }
        return CGImage(
            width: side, height: side, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: side,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: [],
            provider: CGDataProvider(data: Data(bytes) as CFData)!, decode: nil,
            shouldInterpolate: false, intent: .defaultIntent)!
    }()
}
