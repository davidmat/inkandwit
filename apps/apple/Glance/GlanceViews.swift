import SwiftUI
import WidgetKit

/// The widgets as they are drawn. They are in the app too, so that its tests and its pictures can look
/// at them. What they say of the library is hidden on a locked phone where the member wants that.
struct NextGlance: View {
    /// Nil when nobody is signed in.
    let glance: Glance?
    let family: WidgetFamily

    var body: some View {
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
                .font(.headline).widgetAccentable()
            Text(glance?.next.first?.title ?? Nothing.words(glance)).lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .privacySensitive()
    }

    // MARK: The Home Screen

    private var small: some View {
        VStack(alignment: .leading, spacing: 6) {
            GlanceHead(words: "Up next", symbol: "book")
            if let text = glance?.next.first {
                Text(text.title).font(.rowTitle).foregroundStyle(Ink.ink)
                    .lineLimit(4).minimumScaleFactor(0.9)
                Spacer(minLength: 0)
                Text(text.line).font(.meta).foregroundStyle(Ink.inkMuted).lineLimit(1)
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
                words: "Up next", symbol: "book",
                count: glance.map { "\(Glance.short($0.unread)) unread" })
            if let glance, !glance.next.isEmpty {
                ForEach(glance.next) { text in
                    Link(destination: GlanceLink.text(text.id)) {
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text(text.title).font(.display(15, .semiBold, relativeTo: .subheadline))
                                .foregroundStyle(Ink.ink).lineLimit(1)
                            Spacer(minLength: 0)
                            if let minutes = text.minutes {
                                Text("\(minutes) min").font(.meta).foregroundStyle(Ink.inkMuted)
                                    .fixedSize()
                            }
                        }
                        .frame(maxHeight: .infinity)
                        .contentShape(Rectangle())
                    }
                }
                if glance.next.count < 3 { Spacer(minLength: 0) }
            } else {
                Nothing(symbol: "book", words: Nothing.words(glance))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .privacySensitive()
        .widgetURL(glance == nil ? nil : GlanceLink.reading)
    }
}

struct BulletinGlance: View {
    let glance: Glance?
    let family: WidgetFamily

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            GlanceHead(
                words: "Bulletin", symbol: "sparkles",
                count: glance.flatMap { $0.fresh > 0 ? "\(Glance.short($0.fresh)) new" : nil })
            if let card = glance?.card {
                Text(card)
                    .font(.system(family == .systemMedium ? .title3 : .subheadline, design: .serif))
                    .foregroundStyle(Ink.ink)
                    .lineLimit(family == .systemMedium ? 4 : 6).minimumScaleFactor(0.8)
            } else {
                Nothing(symbol: "sparkles", words: glance == nil ? Nothing.words(nil) : "No cards on the board.")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .privacySensitive()
        .widgetURL(glance == nil ? nil : GlanceLink.bulletin)
    }
}

/// The name of the widget, and its number.
private struct GlanceHead: View {
    let words: String
    let symbol: String
    var count: String?

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: symbol).frame(width: 18)
            Text(words)
            Spacer(minLength: 4)
            if let count { Text(count).foregroundStyle(Ink.ink) }
        }
        .font(.meta.weight(.semibold)).foregroundStyle(Ink.inkMuted).lineLimit(1)
        .widgetAccentable()
    }
}

private struct Nothing: View {
    let symbol: String
    let words: String

    static func words(_ glance: Glance?) -> String {
        glance == nil ? "Open the app to see your library here." : "Nothing waits to be read."
    }

    var body: some View {
        VStack(spacing: 8) {
            Image(systemName: symbol).font(.title2).accessibilityHidden(true)
            Text(words).font(.meta).multilineTextAlignment(.center).minimumScaleFactor(0.8)
        }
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
