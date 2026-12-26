import SwiftUI

/// What the account's sheet leads to (decision 1114).
enum MorePlace: Hashable {
    case collections, desk, deleted, membership
    case draft(String)
    case part(MembershipPart)

    var words: String {
        switch self {
        case .collections: "Collections"
        case .desk, .draft: "Writing desk"
        case .deleted: "Deleted"
        case .membership: "Membership"
        case .part(let part): part.words
        }
    }

    var symbol: String {
        switch self {
        case .collections: "square.stack"
        case .desk, .draft: "pencil.and.scribble"
        case .deleted: "trash"
        case .membership, .part: "person.text.rectangle"
        }
    }

    @ViewBuilder var screen: some View {
        switch self {
        case .collections: CollectionsScreen()
        case .desk: DeskScreen()
        case .draft(let id): DraftScreen(id: id)
        case .deleted: DeletedScreen()
        case .membership: MembershipScreen()
        case .part(let part): part.screen
        }
    }

    /// The tests and the pictures open the account's sheet at a place: `-more desk`.
    private static var asked: NavigationPath? {
        #if DEBUG
            var path = NavigationPath()
            switch UserDefaults.standard.string(forKey: "more") {
            case "collections": path.append(MorePlace.collections)
            case "collection": path.append(LibraryPlace.collection("c1"))
            case "desk": path.append(MorePlace.desk)
            case "draft": path.append(MorePlace.draft("dr1"))
            case "deleted": path.append(MorePlace.deleted)
            case "membership": path.append(MorePlace.membership)
            case "librarian": path.append(MorePlace.part(.librarian))
            case "about": path.append(MorePlace.part(.about))
            case "publicist": path.append(MorePlace.part(.publicist))
            case "notifications": path.append(MorePlace.part(.notifications))
            default: return nil
            }
            return path
        #else
            return nil
        #endif
    }

    static var isAsked: Bool { asked != nil }
    static var first: NavigationPath { asked ?? NavigationPath() }
}

/// What a place shows that is read from the API and kept as it was last read: the thing, why there
/// is none, or that it is on its way.
struct Loaded<Thing, Shown: View>: View {
    let thing: Thing?
    let failure: Failure?
    let load: () async -> Void
    @ViewBuilder let shown: (Thing) -> Shown

    var body: some View {
        if let thing {
            shown(thing)
        } else {
            Group {
                if let failure {
                    FailureView(failure: failure, retry: load)
                } else {
                    ProgressView("Loading…").font(.meta)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Ink.paper.color.ignoresSafeArea())
        }
    }
}

/// The one state a list shows while it has no rows.
struct NothingHere: View {
    let title: String
    let words: String

    var body: some View {
        ContentUnavailableView {
            Text(title).font(.heading)
        } description: {
            Text(words).font(.label)
        }
        .foregroundStyle(Ink.ink)
    }
}

extension View {
    /// A row of a list on the paper, as the Library's rows are set.
    func paperRow() -> some View {
        listRowBackground(Color.clear)
            .listRowSeparator(.hidden, edges: .top)
            .listRowSeparatorTint(Ink.hairline.color)
            .listRowInsets(
                EdgeInsets(top: 12, leading: Theme.margin, bottom: 12, trailing: Theme.margin))
    }
}
