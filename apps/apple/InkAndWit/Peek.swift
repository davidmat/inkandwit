import SwiftUI

/// What pressing and holding shows over the menu: a text's name, where it is from and what it says,
/// so that it can be judged without opening it (decision 1139).
struct Peek: View {
    let name: String
    let line: String
    let words: String?

    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(line).font(.meta).foregroundStyle(Ink.inkMuted).lineLimit(2)
            Text(name).font(.heading).foregroundStyle(Ink.ink).lineLimit(4)
            if let words, !words.isEmpty {
                Text(words).font(.prose).foregroundStyle(Ink.inkReading)
                    // The menu needs its room under it.
                    .lineLimit(size.isAccessibilitySize ? 4 : 9)
            }
        }
        .multilineTextAlignment(.leading)
        .padding(20)
        // The system gives a preview the width it asks for, and no more than the screen has.
        .frame(width: 340, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
        .background(Ink.paper)
    }
}

/// The menu of an item, and what it says above it: the same in a list and in Up next.
struct ItemMenu: ViewModifier {
    let item: Item
    /// Said while the phone has no summary of it, as why it is up next.
    var reason: String?
    /// Chooses its Collections.
    let file: (Item) -> Void

    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content.contextMenu {
            ForEach(item.shelf.moves) { move in
                Button(move.words, systemImage: move.symbol) { app.move(item, to: move.shelf) }
            }
            Button("Collections…", systemImage: "square.stack") { file(item) }
            KeepButton(item: item)
            if let url = URL(string: item.url), !item.isUpload {
                ShareLink(item: url)
                Link(destination: url) { Label("Open the original", systemImage: "safari") }
            }
            Button("Delete", systemImage: "trash", role: .destructive) { app.delete(item) }
        } preview: {
            Peek(
                name: item.name, line: item.meta(showsShelf: false),
                words: item.status == .failed
                    ? item.whyFailed : app.library.kept.enrichment(item.id)?.summary ?? reason.map(heard))
        }
    }
}
