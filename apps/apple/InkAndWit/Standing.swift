import Foundation

/// Where the member stands: the tab, and what is open on each (decision 1400). iOS ends an app it
/// needs the room of, and the next opening goes on here. It is kept in the library on the phone, so
/// it leaves with the library and no other member is led to it.
@Observable
final class Standing {
    enum Tab: String, Codable { case reading, reference, periodicals, librarian, search
        /// Places of the sidebar alone, which an iPad has.
        case collections, desk, deleted

        /// The same place in the account's sheet.
        var place: MorePlace? {
            switch self {
            case .collections: .collections
            case .desk: .desk
            case .deleted: .deleted
            default: nil
            }
        }
    }

    private struct Held: Codable {
        var tab: Tab
        var librarian: String?
        var open: [Tab: [LibraryPlace]]
    }

    private static let name = "standing"

    var tab = Tab.reading
    /// Goes up when Reading is asked for from its top, whatever view of it was open.
    private(set) var home = 0
    /// Which of the Librarian's places was open, when it is brought back.
    private(set) var librarian: String?
    private var open: [Tab: [LibraryPlace]] = [:]
    /// The text that is read in the place of the one its list opened: the way back does not change
    /// with a step, and what is brought back does.
    private var stepped: [String: String] = [:]
    /// Goes up with each opening from a list that stands beside the text.
    private(set) var opened = 0
    /// What was brought back, until the library was read again and says that it is all still there.
    @ObservationIgnored private var broughtBack: [Tab: [LibraryPlace]] = [:]

    /// What is open on a tab, over its first page.
    subscript(tab: Tab) -> [LibraryPlace] {
        get { open[tab] ?? [] }
        set {
            open[tab] = newValue.isEmpty ? nil : newValue
            let held = Set(open.values.joined().map(\.id))
            stepped = stepped.filter { held.contains($0.key) }
        }
    }

    /// The reader went on to another text of its list.
    func step(from first: String, to id: String) { stepped[first] = id }

    /// What is read in the first place of a tab.
    func shown(on tab: Tab) -> String? { self[tab].first.map { stepped[$0.id] ?? $0.id } }

    /// Opens a place from the list beside it, in place of what was open there.
    func open(_ place: LibraryPlace, on tab: Tab) {
        stepped[place.id] = nil
        self[tab] = [place]
        opened += 1
    }

    /// Leads to a place from outside, over nothing that was open there.
    func go(to tab: Tab, _ places: [LibraryPlace] = []) {
        self[tab] = places
        self.tab = tab
    }

    /// The top of Reading, where Up next is.
    func goHome() {
        go(to: .reading)
        home += 1
    }

    // MARK: Kept for the next opening

    /// Keeps it when the app is left. Sheets, a search's words and what plays are not kept.
    func keep(librarian: String?, in kept: Kept) {
        guard kept.me != nil else { return }
        let now = open.mapValues { $0.map { $0.reading(stepped[$0.id] ?? $0.id) } }
        try? kept.keep(Held(tab: tab, librarian: librarian, open: now), as: Self.name)
    }

    /// Goes where it was kept, past what left the library since.
    func bringBack(from kept: Kept) {
        if isAskedFor { return }
        guard let held = kept.last(Self.name, as: Held.self) else { return }
        tab = held.tab
        librarian = held.librarian
        open = held.open.mapValues { $0.stillThere(in: kept) }.filter { !$0.value.isEmpty }
        broughtBack = open
    }

    /// The tests and the pictures open the app at a place, `-place search`, and on an item, `-item p1`.
    private var isAskedFor: Bool {
        #if DEBUG
            let asked = UserDefaults.standard
            if let place = asked.string(forKey: "place").flatMap(Tab.init) { tab = place }
            if let item = asked.string(forKey: "item") { open = [.reading: [.item(item)]] }
            return asked.string(forKey: "place") != nil || asked.string(forKey: "item") != nil
        #else
            return false
        #endif
    }

    /// The app is on the screen. Should it end now, something went wrong, and what was open may be
    /// why: the next opening then begins at the start.
    func forget(in kept: Kept) { kept.forget(Self.name) }

    /// The library was read again: what was brought back and is gone by now gives way to its list,
    /// unless the member went on meanwhile.
    func check(in kept: Kept) {
        for (tab, places) in broughtBack where self[tab] == places {
            let there = places.stillThere(in: kept)
            if there != places { self[tab] = there }
        }
        broughtBack = [:]
    }

    /// Nobody is signed in any more.
    func clear() {
        tab = .reading
        librarian = nil
        open = [:]
        stepped = [:]
        broughtBack = [:]
    }
}

extension LibraryPlace {
    /// The id of what it shows; the cards that left the board have none, nor has the log of changes as a whole.
    var id: String {
        switch self {
        case .item(let id, _), .page(let id), .entry(let id), .collection(let id): id
        case .changes(let id): id ?? ""
        case .history: ""
        }
    }

    /// The same kind of place with the text that is read there, at the place it was left and not at
    /// the highlight it was opened for.
    fileprivate func reading(_ id: String) -> LibraryPlace {
        switch self {
        case .item: .item(id)
        case .entry: .entry(id)
        default: self
        }
    }

    fileprivate func isThere(in kept: Kept) -> Bool {
        switch self {
        case .item(let id, _): kept.item(id) != nil
        case .entry(let id): kept.entry(id) != nil
        // Kept when they were opened (decision 1110), and let go when the API no longer has them.
        case .page(let id): kept.last("page:\(id)", as: Page.self) != nil
        case .collection(let id): kept.last("collection:\(id)", as: CollectionDetail.self) != nil
        case .history, .changes: true
        }
    }
}

extension [LibraryPlace] {
    /// As far as all of it is still in the library: what was opened from a thing goes with it.
    fileprivate func stillThere(in kept: Kept) -> [LibraryPlace] {
        Array(prefix { $0.isThere(in: kept) })
    }
}
