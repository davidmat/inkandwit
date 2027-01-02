import SwiftUI
import WidgetKit

/// The widgets as they are drawn. They are in the app too, so that its tests and its pictures can look
/// at them. What they say of the library is hidden on a locked phone where the member wants that.
struct NextGlance: View {
    /// Nil when nobody is signed in.
    let glance: Glance?
    let family: WidgetFamily
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        shown.dynamicTypeSize(...family.largest)
    }

    @ViewBuilder private var shown: some View {
        switch family {
        case .accessoryInline: inline
        case .accessoryCircular: circle.widgetURL(glance == nil ? nil : GlanceLink.reading)
        case .accessoryRectangular: rectangle.widgetURL(address)
        case .systemMedium: medium
        default: small.widgetURL(address)
        }
    }

    private var unread: Int { glance?.unread ?? 0 }
    private var address: URL? {
        glance?.next.first.map { GlanceLink.text($0.id) } ?? (glance == nil ? nil : GlanceLink.reading)
    }

    // MARK: The Lock Screen

    private var inline: some View {
        Label(glance == nil ? "Ink & Wit" : "\(Glance.short(unread)) unread", systemImage: "book")
            .privacySensitive()
            .widgetURL(glance == nil ? nil : GlanceLink.reading)
    }

    private var circle: some View {
        ZStack {
            AccessoryWidgetBackground()
            VStack(spacing: 0) {
                Image(systemName: "book").font(.caption)
                if glance != nil {
                    Text(Glance.short(unread)).font(.title3.weight(.semibold)).minimumScaleFactor(0.6)
                        .privacySensitive()
                }
            }
            .widgetAccentable()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(glance == nil ? "Ink & Wit" : "\(unread) unread")
    }

    private var rectangle: some View {
        VStack(alignment: .leading, spacing: 1) {
            Label(glance == nil ? "Ink & Wit" : "\(Glance.short(unread)) unread", systemImage: "book")
                .font(.headline).lineLimit(1).minimumScaleFactor(0.7).widgetAccentable()
            Text(glance?.next.first?.title ?? Nothing.words(glance)).lineLimit(2).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .privacySensitive()
    }

    // MARK: The Home Screen

    private var small: some View {
        VStack(alignment: .leading, spacing: 6) {
            GlanceHead(words: String(localized: "Up next"), symbol: "book")
            if let text = glance?.next.first {
                Text(text.title).font(.rowTitle).foregroundStyle(Ink.ink)
                    .lineLimit(4).minimumScaleFactor(0.8).layoutPriority(1)
                Spacer(minLength: 0)
                // In large text the title needs its room.
                if !size.isAccessibilitySize {
                    Text(text.line).font(.meta).foregroundStyle(Ink.inkMuted).lineLimit(1)
                }
            } else {
                Nothing(symbol: "book", words: Nothing.words(glance))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .privacySensitive()
    }

    private var medium: some View {
        VStack(alignment: .leading, spacing: 8) {
            GlanceHead(
                words: String(localized: "Up next"), symbol: "book",
                count: glance.map { String(localized: "\(Glance.short($0.unread)) unread") })
            if let glance, !glance.next.isEmpty {
                // As many as fit whole: fewer in large text.
                ViewThatFits(in: .vertical) {
                    rows(glance.next)
                    rows(glance.next.prefix(2))
                    rows(glance.next.prefix(1))
                }
            } else {
                Nothing(symbol: "book", words: Nothing.words(glance))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .privacySensitive()
        .widgetURL(glance == nil ? nil : GlanceLink.reading)
    }

    private func rows(_ texts: some RandomAccessCollection<Glance.Text>) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(texts) { text in
                Link(destination: GlanceLink.text(text.id)) {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(text.title).font(.display(15, .semiBold, relativeTo: .subheadline))
                            .foregroundStyle(Ink.ink).lineLimit(1)
                        Spacer(minLength: 0)
                        if !size.isAccessibilitySize, let minutes = text.minutes {
                            Text("\(minutes) min").font(.meta).foregroundStyle(Ink.inkMuted)
                                .fixedSize()
                        }
                    }
                    .frame(maxHeight: texts.count == 3 ? .infinity : nil)
                    .contentShape(Rectangle())
                }
            }
            if texts.count < 3 { Spacer(minLength: 0) }
        }
    }
}

struct BulletinGlance: View {
    let glance: Glance?
    let family: WidgetFamily

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            GlanceHead(
                words: String(localized: "Bulletin"), symbol: "sparkles",
                count: glance.flatMap {
                    $0.fresh > 0 ? String(localized: "\(Glance.short($0.fresh)) new") : nil
                })
            if let card = glance?.card {
                Text(card)
                    .font(.system(family == .systemMedium ? .title3 : .subheadline, design: .serif))
                    .foregroundStyle(Ink.ink)
                    .lineLimit(family == .systemMedium ? 4 : 6).minimumScaleFactor(0.8)
            } else {
                Nothing(
                    symbol: "sparkles",
                    words: glance == nil ? Nothing.words(nil) : String(localized: "No cards on the board."))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .privacySensitive()
        .widgetURL(glance == nil ? nil : GlanceLink.bulletin)
        .dynamicTypeSize(...family.largest)
    }
}

extension WidgetFamily {
    /// A widget does not grow with its text, so past this size less of it would be read, not more.
    fileprivate var largest: DynamicTypeSize {
        switch self {
        case .systemMedium: .accessibility5
        case .systemSmall: .accessibility2
        default: .accessibility1
        }
    }
}

/// The name of the widget, and its number. It has one line to be on, so what it stands over grows
/// further than it does.
private struct GlanceHead: View {
    let words: String
    let symbol: String
    var count: String?

    var body: some View {
        HeadLine(words: words, symbol: symbol, count: count)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
}

private struct HeadLine: View {
    let words: String
    let symbol: String
    var count: String?
    @ScaledMetric(relativeTo: .footnote) private var width = 18.0

    var body: some View {
        // In large text the number goes first, then the sign.
        ViewThatFits(in: .horizontal) {
            row(sign: true, count: count)
            row(sign: true, count: nil)
            row(sign: false, count: nil)
        }
        .font(.meta.weight(.semibold)).foregroundStyle(Ink.inkMuted).lineLimit(1)
        .widgetAccentable()
    }

    private func row(sign: Bool, count: String?) -> some View {
        HStack(spacing: 5) {
            if sign { Image(systemName: symbol).frame(width: width) }
            Text(words)
            Spacer(minLength: 4)
            if let count { Text(count).foregroundStyle(Ink.ink) }
        }
    }
}

private struct Nothing: View {
    let symbol: String
    let words: String

    static func words(_ glance: Glance?) -> String {
        glance == nil
            ? String(localized: "Open the app to see your library here.")
            : String(localized: "Nothing waits to be read.")
    }

    var body: some View {
        ViewThatFits(in: .vertical) {
            VStack(spacing: 8) {
                Image(systemName: symbol).font(.title2).accessibilityHidden(true)
                Text(words).fixedSize(horizontal: false, vertical: true)
            }
            Text(words).minimumScaleFactor(0.6)
        }
        .font(.meta).multilineTextAlignment(.center)
        .foregroundStyle(Ink.inkMuted)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

extension Glance {
    /// In the system's gallery of widgets, before there is anything to show.
    nonisolated static let sample = Glance(
        next: [
            Text(id: "1", title: "How to read a book twice", site: "example.com", minutes: 8),
            Text(id: "2", title: "The quiet life of city trees", site: "example.org", minutes: 12),
            Text(id: "3", title: "Notes on margins", site: "example.net", minutes: 5),
        ],
        unread: 12, card: "Two texts you saved this week disagree about street trees.", fresh: 2)
}
