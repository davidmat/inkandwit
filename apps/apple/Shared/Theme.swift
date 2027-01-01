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

/// Bricolage for titles and names, and the system's own for the rest (decision 1121): New York for
/// what is read, as the texts themselves are set, and San Francisco for the app's own words and for
/// what is typed (decision 1131). Every size follows the reader's own text size (Dynamic Type).
extension Font {
    static func display(_ size: CGFloat, _ weight: DisplayWeight, relativeTo style: TextStyle)
        -> Font
    { .custom(weight.rawValue, size: size, relativeTo: style) }

    static let rowTitle = display(17, .semiBold, relativeTo: .body)
    /// The small line under a name.
    static let meta: Font = .footnote
    static let label: Font = .subheadline
    static let heading = display(20, .extraBold, relativeTo: .title3)
    static let prose = system(.body, design: .serif)
    static let quote = prose.italic()
}

nonisolated enum DisplayWeight: String {
    case semiBold = "BricolageGrotesque-SemiBold"
    case bold = "BricolageGrotesque-Bold"
    case extraBold = "BricolageGrotesque-ExtraBold"
}

enum Theme {
    /// The system's margin on a phone, where a large title starts.
    static let margin: CGFloat = 16

    /// The bars' titles are Bricolage. A tab's stands large at the start of its bar (decision 1128).
    static func apply() {
        let bar = UINavigationBar.appearance()
        bar.largeTitleTextAttributes = [
            .font: scaled(.extraBold, 28, .title1), .foregroundColor: Ink.ink.ui,
        ]
        bar.titleTextAttributes = [
            .font: scaled(.bold, 17, .headline), .foregroundColor: Ink.ink.ui,
        ]
        // Search has five scopes, and "Highlights" is cut at the system's own size.
        let scopes = UISegmentedControl.appearance(whenContainedInInstancesOf: [UISearchBar.self])
        scopes.setTitleTextAttributes([.font: UIFont.systemFont(ofSize: 11.5)], for: .normal)
        scopes.setTitleTextAttributes(
            [.font: UIFont.systemFont(ofSize: 11.5, weight: .medium)], for: .selected)
    }

    private static func scaled(_ weight: DisplayWeight, _ size: CGFloat, _ style: UIFont.TextStyle)
        -> UIFont
    {
        let font = UIFont(name: weight.rawValue, size: size) ?? .systemFont(ofSize: size)
        return UIFontMetrics(forTextStyle: style).scaledFont(for: font)
    }
}

/// A printed card, for the welcome alone. Paper, a line around it and the hard offset
/// (docs/design-system.md).
struct RisoCard: ViewModifier {
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 20)
        content
            .background(Ink.paperRaised, in: shape)
            .overlay(shape.strokeBorder(Ink.inkLine, lineWidth: 2))
            .background {
                shape.fill(Ink.pink).offset(x: 5, y: 5)
            }
    }
}

extension View {
    func risoCard() -> some View { modifier(RisoCard()) }

    /// The system's box around what belongs together, on raised paper.
    func boxed() -> some View {
        GroupBox { frame(maxWidth: .infinity, alignment: .leading) }
            .backgroundStyle(Ink.paperRaised)
            // As round as a section of a list: a colour of its own takes the box its corners.
            .clipShape(.rect(cornerRadius: 26))
    }

    /// The rows of a grouped list on raised paper, which the system would draw grey at night. It goes
    /// on the rows (a `Group` of them), since a list passes no background on to its own.
    func raisedRows() -> some View { listRowBackground(Ink.paperRaised.color) }

    /// The line over a row of a plain list, which the first one goes without: nothing is above it.
    func topLine(_ isShown: Bool) -> some View {
        listRowSeparator(isShown ? .automatic : .hidden, edges: .top)
    }

    /// The paper every page is printed on.
    func onPaper() -> some View { modifier(OnPaper()) }

    /// A sheet over part of the page: glass, and paper once it is pulled up.
    func partSheet(_ detents: Set<PresentationDetent> = [.medium, .large]) -> some View {
        modifier(PartSheet(detents: detents))
    }

    /// The words on a fill of the ink, or of the pink.
    func onFill(_ words: InkColor = Ink.onAction) -> some View { modifier(OnFill(words: words)) }

    /// The words of a button that is a row of a list.
    func rowAction() -> some View { modifier(RowAction()) }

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

    func makeBody(configuration: Configuration) -> some View {
        Button(role: configuration.role, action: configuration.trigger) {
            configuration.label.onFill(words)
        }
        .buttonStyle(.borderedProminent)
        .controlSize(size)
        .tint(fill.color)
    }
}

/// The other answer beside a filled button, or the only one where nothing is decided: the same shape
/// in the palest grey, so that it never looks like a button that waits.
struct PaleButton: PrimitiveButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        FilledButton(fill: Ink.tint, words: Ink.ink).makeBody(configuration: configuration)
    }
}

/// A button that is words alone: the system's, with a finger's room around the words.
struct QuietButton: PrimitiveButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        Button(role: configuration.role, action: configuration.trigger) {
            configuration.label
                .rowAction()
                .frame(minWidth: 44, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .tint(Ink.link.color)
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

/// Words that do something in a row of a list, whose own colour would say nothing of a button that
/// waits.
private struct RowAction: ViewModifier {
    @Environment(\.isEnabled) private var isEnabled

    func body(content: Content) -> some View {
        content.foregroundStyle(isEnabled ? AnyShapeStyle(Ink.link) : AnyShapeStyle(.tertiary))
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
