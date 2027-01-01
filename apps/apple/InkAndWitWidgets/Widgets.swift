import AppIntents
import SwiftUI
import WidgetKit

@main
struct InkWidgets: WidgetBundle {
    var body: some Widget {
        NextWidget()
        BulletinWidget()
        SaveCopiedControl()
    }
}

nonisolated struct GlanceEntry: TimelineEntry {
    let date: Date
    let glance: Glance?
}

/// One entry, which stands until the app says that something changed.
nonisolated struct GlanceProvider: TimelineProvider {
    func placeholder(in context: Context) -> GlanceEntry { GlanceEntry(date: .now, glance: .sample) }

    func getSnapshot(in context: Context, completion: @escaping @Sendable (GlanceEntry) -> Void) {
        let glance = GlanceFile.shared?.read()
        completion(GlanceEntry(date: .now, glance: glance ?? (context.isPreview ? .sample : nil)))
    }

    func getTimeline(
        in context: Context, completion: @escaping @Sendable (Timeline<GlanceEntry>) -> Void
    ) {
        let entry = GlanceEntry(date: .now, glance: GlanceFile.shared?.read())
        completion(Timeline(entries: [entry], policy: .never))
    }
}

struct NextWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "next", provider: GlanceProvider()) { entry in
            Sized { NextGlance(glance: entry.glance, family: $0) }
        }
        .configurationDisplayName("Up next")
        .description("What to read next, and how much waits.")
        .supportedFamilies([
            .systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular, .accessoryInline,
        ])
    }
}

struct BulletinWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "bulletin", provider: GlanceProvider()) { entry in
            Sized { BulletinGlance(glance: entry.glance, family: $0) }
        }
        .configurationDisplayName("Bulletin")
        .description("The Librarian’s newest card.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

/// Tells a widget how large it is, and gives it its paper.
private struct Sized<Content: View>: View {
    @Environment(\.widgetFamily) private var family
    @ViewBuilder let content: (WidgetFamily) -> Content

    var body: some View {
        content(family).containerBackground(for: .widget) { Ink.paperRaised.color }
    }
}

struct SaveCopiedControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "save-copied") {
            ControlWidgetButton(action: SaveCopiedIntent()) {
                Label("Save the copied link", systemImage: "link.badge.plus")
            }
        }
        .displayName("Save the copied link")
        .description("Opens Ink & Wit and saves the link you copied.")
    }
}
