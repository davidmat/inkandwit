import SwiftUI
import UIKit

/// One colour of the design tokens, by day and by night (docs/design/riso-tokens.json).
nonisolated struct InkColor: ShapeStyle, Sendable {
    let light: (UInt32, Double)
    let dark: (UInt32, Double)
    /// By day and by night on a phone that is set to Increase Contrast, where it differs.
    var strong: (light: (UInt32, Double), dark: (UInt32, Double))?

    var ui: UIColor {
        let usual = (light: light, dark: dark)
        let strong = self.strong ?? usual
        return UIColor { traits in
            let pair = traits.accessibilityContrast == .high ? strong : usual
            let (code, alpha) = traits.userInterfaceStyle == .dark ? pair.dark : pair.light
            return UIColor(
                red: CGFloat(code >> 16 & 0xFF) / 255, green: CGFloat(code >> 8 & 0xFF) / 255,
                blue: CGFloat(code & 0xFF) / 255, alpha: alpha)
        }
    }

    var color: Color { Color(uiColor: ui) }

    func resolve(in environment: EnvironmentValues) -> Color.Resolved {
        color.resolve(in: environment)
    }
}

/// The two typefaces. Every size follows the reader's own text size (Dynamic Type).
extension Font {
    static func display(_ size: CGFloat, _ weight: DisplayWeight, relativeTo style: TextStyle)
        -> Font
    { .custom(weight.rawValue, size: size, relativeTo: style) }

    static let rowTitle = display(17, .semiBold, relativeTo: .body)
    static let meta = display(13, .medium, relativeTo: .footnote)
    static let label = display(15, .semiBold, relativeTo: .subheadline)
    static let heading = display(20, .extraBold, relativeTo: .title3)
    static let prose = custom("Spectral-Regular", size: 18, relativeTo: .body)
    static let quote = custom("Spectral-Italic", size: 18, relativeTo: .body)
}

nonisolated enum DisplayWeight: String {
    case medium = "BricolageGrotesque-Medium"
    case semiBold = "BricolageGrotesque-SemiBold"
    case bold = "BricolageGrotesque-Bold"
    case extraBold = "BricolageGrotesque-ExtraBold"
}

enum Theme {
    /// The system's margin on a phone, where a large title starts.
    static let margin: CGFloat = 16

    /// The bars' titles are Bricolage, and a place's large title carries the pink overprint.
    static func apply() {
        let bar = UINavigationBar.appearance()
        let ghost = NSShadow()
        ghost.shadowColor = Ink.pink.ui
        ghost.shadowOffset = CGSize(width: 3, height: 2)
        ghost.shadowBlurRadius = 0
        bar.largeTitleTextAttributes = [
            .font: scaled(.extraBold, 36, .largeTitle), .foregroundColor: Ink.ink.ui,
            .shadow: ghost,
        ]
        bar.titleTextAttributes = [
            .font: scaled(.bold, 17, .headline), .foregroundColor: Ink.ink.ui,
        ]
    }

    private static func scaled(_ weight: DisplayWeight, _ size: CGFloat, _ style: UIFont.TextStyle)
        -> UIFont
    {
        let font = UIFont(name: weight.rawValue, size: size) ?? .systemFont(ofSize: size)
        return UIFontMetrics(forTextStyle: style).scaledFont(for: font)
    }
}

/// A standalone card of content: paper with a line around it. The one a screen is about also has the hard
/// offset (docs/design-system.md): no blur, no soft shadow.
struct RisoCard: ViewModifier {
    var focal = false

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 20)
        content
            .background(Ink.paperRaised, in: shape)
            .overlay(shape.strokeBorder(Ink.inkLine, lineWidth: 2))
            .background {
                if focal { shape.fill(Ink.pink).offset(x: 5, y: 5) }
            }
    }
}

extension View {
    func risoCard(focal: Bool = false) -> some View { modifier(RisoCard(focal: focal)) }

    /// The rows of a grouped list on raised paper, which the system would draw grey at night. It goes
    /// on the rows (a `Group` of them), since a list passes no background on to its own.
    func raisedRows() -> some View { listRowBackground(Ink.paperRaised.color) }

    /// The paper every page is printed on.
    func onPaper() -> some View { modifier(OnPaper()) }

    /// A sheet over part of the page: glass, and paper once it is pulled up.
    func partSheet(_ detents: Set<PresentationDetent> = [.medium, .large]) -> some View {
        modifier(PartSheet(detents: detents))
    }

    /// A field to write in.
    func field() -> some View { modifier(FieldBox()) }

    /// The words on a fill of the ink, or of the pink.
    func onFill(_ words: InkColor = Ink.onAction) -> some View { modifier(OnFill(words: words)) }

    /// A sign in a bar: in the system's one quiet colour, since colour there is for the one button
    /// that matters.
    func barSign() -> some View { tint(Color.primary) }

    /// The one filled button of a bar, or of what floats over a page.
    func prominentGlass() -> some View {
        buttonStyle(.glassProminent).tint(Ink.action.color)
    }

    /// A panel of glass that floats over a page, for what is done there.
    func floating() -> some View { glassEffect(.regular, in: .rect(cornerRadius: 26)) }
}

/// The button a page is about: the system's own, filled with the ink. Pink is for Add, and for
/// signing in.
struct FilledButton: PrimitiveButtonStyle {
    var fill = Ink.action
    var words = Ink.onAction
    var size = ControlSize.large
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        Button(role: configuration.role, action: configuration.trigger) {
            configuration.label.font(.label).onFill(words)
        }
        .buttonStyle(.borderedProminent)
        .buttonBorderShape(.capsule)
        .controlSize(size)
        .tint(fill.color)
        // One that waits is a lighter print of itself. The system's is black on a dark sheet, and on a
        // light one it is hardly there.
        .overlay {
            if !isEnabled {
                ZStack {
                    Capsule().fill(Ink.paper.color)
                    Capsule().fill(fill.color.opacity(0.4))
                    configuration.label.font(.label).foregroundStyle(words.color)
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
        }
    }
}

/// A button beside the filled one.
struct OutlinedButton: PrimitiveButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        Button(role: configuration.role, action: configuration.trigger) {
            configuration.label.font(.label)
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.capsule)
        .controlSize(.large)
        .tint(Ink.ink.color)
    }
}

/// Words on a filled button. One that cannot be pressed is drawn grey by the system, words too.
private struct OnFill: ViewModifier {
    let words: InkColor
    @Environment(\.isEnabled) private var isEnabled

    func body(content: Content) -> some View {
        content.foregroundStyle(isEnabled ? AnyShapeStyle(words) : AnyShapeStyle(.secondary))
    }
}

/// A field to write in: filled, as the system's own rows are. The line is for who asks the phone
/// for more contrast.
private struct FieldBox: ViewModifier {
    @Environment(\.colorSchemeContrast) private var contrast

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 20)
        content
            .background(Ink.paperRaised, in: shape)
            .overlay { if contrast == .increased { shape.strokeBorder(Ink.inkLine, lineWidth: 1) } }
    }
}

/// The paper of a page. On a sheet of part of the screen's height, which is the system's glass, it is
/// a thin sheet: what lies behind is a hint, and never runs through the words.
private struct OnPaper: ViewModifier {
    @Environment(\.isOnGlass) private var isOnGlass

    func body(content: Content) -> some View {
        content.scrollContentBackground(.hidden)
            .background(Ink.paper.color.opacity(isOnGlass ? 0.8 : 1).ignoresSafeArea())
    }
}

/// A sheet that opens at part of the screen's height. Pulled up all the way it is a page, on paper.
private struct PartSheet: ViewModifier {
    let detents: Set<PresentationDetent>
    @State private var detent = PresentationDetent.medium

    func body(content: Content) -> some View {
        content
            .environment(\.isOnGlass, detent != .large)
            .presentationDetents(detents, selection: $detent)
    }
}

extension EnvironmentValues {
    /// Whether what is drawn lies on a sheet of glass.
    @Entry var isOnGlass = false
}

/// A button that is words alone, with a finger's room around them.
struct QuietButton: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.label)
            .foregroundStyle(Ink.link)
            .frame(minWidth: 44, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
            .opacity(!isEnabled ? 0.45 : configuration.isPressed ? 0.7 : 1)
    }
}
