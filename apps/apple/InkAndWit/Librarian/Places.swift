import SwiftUI

/// Where a link inside the app leads, from any of its stacks.
enum LibraryPlace: Hashable, Codable {
    /// An item, at one of its highlights when it is about one.
    case item(String, at: String? = nil)
    case page(String)
    case entry(String)
    case collection(String)
    /// The cards that left the board.
    case history
    /// What was changed for the member, at one of the changes when it is about one.
    case changes(at: String? = nil)
}

extension View {
    /// Says what a stack opens for each place.
    func libraryPlaces() -> some View {
        navigationDestination(for: LibraryPlace.self) { $0.screen.environment(\.closes, nil) }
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
        case .changes(let id): ChangesScreen(at: id)
        }
    }
}

/// An address of the web, and no other kind: what a page or a model wrote opens no other app.
func webAddress(_ text: String) -> URL? {
    guard let url = URL(string: text), ["http", "https"].contains(url.scheme?.lowercased())
    else { return nil }
    return url
}

extension LibraryPlace {
    /// What the app opens for a thing the API names by its type and its id.
    init?(_ type: String, _ id: String, in kept: Kept) {
        switch type {
        case "item": self = .item(id)
        case "page": self = .page(id)
        case "entry":
            guard kept.entry(id) != nil else { return nil }
            self = .entry(id)
        case "collection": self = .collection(id)
        case "activity": self = .changes(at: id)
        case "topic":
            // A Topic is its page, which the index knows by the Topic.
            guard
                let topic = kept.last("encyclopedia", as: EncyclopediaIndex.self)?
                    .topics.first(where: { $0.page.topicId == id })
            else { return nil }
            self = .page(topic.page.id)
        default: return nil
        }
    }
}

extension Activity {
    /// What the change was made to, where the app can show it.
    func place(in kept: Kept) -> LibraryPlace? {
        switch targetType {
        // The library on the phone is whole: what it does not hold is deleted.
        case "item": return kept.item(targetId) == nil ? nil : .item(targetId)
        case "page_comment": return origin?.pageId.map { .page($0) }
        default: return LibraryPlace(targetType, targetId, in: kept)
        }
    }
}

extension CardRef {
    func place(in kept: Kept) -> LibraryPlace? { LibraryPlace(type, id, in: kept) }

    var kind: String {
        switch type {
        case "item": String(localized: "Item")
        case "page": String(localized: "Page")
        case "topic": String(localized: "Topic")
        case "collection": String(localized: "Collection")
        case "entry": String(localized: "Feeds")
        case "activity": String(localized: "Change")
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
        case "activity": "checklist"
        default: "link"
        }
    }
}

/// A kind of page as a word, where the catalogue's name for it is not at hand.
func kindWords(_ key: String) -> String {
    let words = key.replacingOccurrences(of: "_", with: " ")
    return heard(words.firstLarge)
}
