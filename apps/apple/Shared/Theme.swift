import SwiftUI
import UIKit

/// One colour of the design tokens, by day and by night (docs/design/riso-tokens.json).
nonisolated struct InkColor: ShapeStyle, Sendable {
    let light: (UInt32, Double)
    let dark: (UInt32, Double)

    var ui: UIColor {
        let (light, dark) = (light, dark)
        return UIColor { traits in
            let (code, alpha) = traits.userInterfaceStyle == .dark ? dark : light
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

/// A standalone card: paper with a line around it. The one a screen is about also has the hard
/// offset (docs/design-system.md): no blur, no soft shadow.
struct RisoCard: ViewModifier {
    var focal = false

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 14)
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
    func onPaper() -> some View {
        scrollContentBackground(.hidden).background(Ink.paper.color.ignoresSafeArea())
    }
}

/// The button a page is about: filled with the ink. Pink is for Add, and for signing in.
struct FilledButton: ButtonStyle {
    var fill = Ink.action
    var words = Ink.onAction

    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.label)
            .foregroundStyle(words)
            .padding(.horizontal, 20)
            .frame(minHeight: 48)
            .background(fill, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Ink.inkLine, lineWidth: 2))
            .opacity(!isEnabled ? 0.45 : configuration.isPressed ? 0.7 : 1)
    }
}

/// A button beside the filled one: the line alone.
struct OutlinedButton: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.label)
            .foregroundStyle(Ink.ink)
            .padding(.horizontal, 20)
            .frame(minHeight: 48)
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Ink.inkLine, lineWidth: 2))
            .contentShape(Rectangle())
            .opacity(!isEnabled ? 0.45 : configuration.isPressed ? 0.7 : 1)
    }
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
