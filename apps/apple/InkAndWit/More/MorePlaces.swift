import SwiftUI

/// What the account's sheet leads to (decision 1114).
enum MorePlace: Hashable {
    case collections, desk, deleted, membership, invitations, runs, phone
    case draft(String)
    case part(MembershipPart)

    var words: String {
        switch self {
        case .collections: String(localized: "Collections")
        case .desk, .draft: String(localized: "Writing desk")
        case .deleted: String(localized: "Deleted")
        case .membership: String(localized: "Membership")
        case .invitations: String(localized: "Invitations")
        case .runs: String(localized: "The Librarian’s runs")
        case .phone: String(localized: "On this \(ThisDevice.name)")
        case .part(let part): part.words
        }
    }

    var symbol: String {
        switch self {
        case .collections: "square.stack"
        case .desk, .draft: "pencil.and.scribble"
        case .deleted: "trash"
        case .membership: "person.text.rectangle"
        case .invitations: "envelope"
        case .runs: "sparkles"
        case .phone: "internaldrive"
        case .part(let part): part.symbol
        }
    }

    @ViewBuilder var screen: some View {
        switch self {
        case .collections: CollectionsScreen()
        case .desk: DeskScreen()
        case .draft(let id): DraftScreen(id: id)
        case .deleted: DeletedScreen()
        case .membership: MembershipScreen()
        case .invitations: InvitationsScreen()
        case .runs: RunsScreen()
        case .phone: PhoneScreen()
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
            case "invitations": path.append(MorePlace.invitations)
            case "runs": path.append(MorePlace.runs)
            case "phone": path.append(MorePlace.phone)
            case "librarian": path.append(MorePlace.part(.librarian))
            case "about": path.append(MorePlace.part(.about))
            case "publicist": path.append(MorePlace.part(.publicist))
            case "notifications": path.append(MorePlace.part(.notifications))
            case "card": break
            case "ai": path.append(MorePlace.part(.ai))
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
                    ProgressView("Loading…")
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .onPaper()
        }
    }
}

extension View {
    /// A row of a plain list, on the paper of its page.
    func paperRow() -> some View { listRowBackground(Color.clear) }

    /// The words over and under a group of rows, in one quiet colour on every page. A page's own ink,
    /// which the rows take, would reach them too.
    func groupWords() -> some View { font(.meta).foregroundStyle(Ink.inkMuted) }
    func groupName() -> some View {
        font(.subheadline.weight(.semibold)).foregroundStyle(Ink.inkMuted).textCase(nil)
    }
}

/// The name over a group of rows.
struct GroupName: View {
    let words: String
    init(_ words: String) { self.words = words }

    var body: some View { Text(words).groupName() }
}

extension Section where Parent == GroupName, Content: View, Footer == EmptyView {
    init(named name: String, @ViewBuilder content: () -> Content) {
        self.init(content: content, header: { GroupName(name) })
    }
}
