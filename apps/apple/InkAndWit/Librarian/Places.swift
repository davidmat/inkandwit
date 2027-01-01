import SwiftUI

/// Where a link inside the app leads, from any of its stacks.
enum LibraryPlace: Hashable {
    /// An item, at one of its highlights when it is about one.
    case item(String, at: String? = nil)
    case page(String)
    case entry(String)
    case collection(String)
    /// The cards that left the board.
    case history
}

extension View {
    /// Says what a stack opens for each place.
    func libraryPlaces() -> some View {
        navigationDestination(for: LibraryPlace.self) { $0.screen }
            .navigationDestination(for: String.self) { ItemScreen(id: $0) }
    }
}

extension LibraryPlace {
    @ViewBuilder var screen: some View {
        switch self {
        case .item(let id, let highlight): ItemScreen(id: id, highlight: highlight)
        case .page(let id): PageScreen(id: id)
        case .entry(let id): EntryScreen(id: id)
        case .collection(let id): CollectionScreen(id: id)
        case .history: HistoryScreen()
        }
    }
}

/// An address of the web, and no other kind: what a page or a model wrote opens no other app.
func webAddress(_ text: String) -> URL? {
    guard let url = URL(string: text), ["http", "https"].contains(url.scheme?.lowercased())
    else { return nil }
    return url
}

extension CardRef {
    /// What the app opens for it itself.
    func place(in kept: Kept) -> LibraryPlace? {
        switch type {
        case "item": return .item(id)
        case "page": return .page(id)
        case "entry": return kept.entry(id) == nil ? nil : .entry(id)
        case "collection": return .collection(id)
        case "topic":
            // A Topic is its page, which the index knows by the Topic.
            return kept.last("encyclopedia", as: EncyclopediaIndex.self)?
                .topics.first { $0.page.topicId == id }.map { .page($0.page.id) }
        default: return nil
        }
    }

    /// What the web app has for it, where the app has nothing yet.
    var address: URL? {
        switch type {
        case "topic": AppEnvironment.web.appending(path: "topics").appending(path: id)
        case "activity": AppEnvironment.web.appending(path: "activity")
        default: nil
        }
    }

    var kind: String {
        switch type {
        case "item": "Item"
        case "page": "Page"
        case "topic": "Topic"
        case "collection": "Collection"
        case "entry": "Feeds"
        default: ""
        }
    }

    var symbol: String {
        switch type {
        case "item": "doc.text"
        case "page": "book.closed"
        case "topic": "tag"
        case "collection": "square.stack"
        case "entry": "newspaper"
        default: "link"
        }
    }
}

/// A kind of page as a word, where the catalogue's name for it is not at hand.
func kindWords(_ key: String) -> String {
    let words = key.replacingOccurrences(of: "_", with: " ")
    return words.prefix(1).uppercased() + words.dropFirst()
}
