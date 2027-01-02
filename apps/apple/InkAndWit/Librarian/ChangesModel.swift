import Foundation

/// What was changed, as the app's places name it; the Library is everything no other place holds
/// (`ACTIVITY_TARGETS` in packages/schema).
enum ChangedPlace: String, CaseIterable, Identifiable {
    case library, encyclopedia, periodicals, writing
    var id: Self { self }

    var words: String {
        switch self {
        case .library: String(localized: "Library")
        case .encyclopedia: String(localized: "Encyclopedia")
        case .periodicals: String(localized: "Feeds")
        case .writing: String(localized: "Writing desk")
        }
    }

    init(of type: String) {
        switch type {
        case "page", "page_kind", "page_comment": self = .encyclopedia
        case "source", "entry": self = .periodicals
        case "pitch", "draft": self = .writing
        default: self = .library
        }
    }
}

/// The log of what was changed for the member, each change with its reason and its Undo
/// (decision 1450).
@Observable
final class ChangesModel {
    /// How far back a change that a card points to is looked for.
    private static let farthest = 10

    private let library: Library
    private(set) var changes: [Activity]?
    private(set) var failure: Failure?
    private(set) var hasMore = false
    /// The rest could not be read.
    private(set) var isCutShort = false
    /// What is being taken back now.
    private(set) var undoing: Set<String> = []
    private(set) var place: ChangedPlace?
    private(set) var role: ActivityRole?
    private var next: String?
    private var isReadingMore = false
    /// Goes up with each reading, each choice and each Undo: an answer to an earlier question is
    /// not shown.
    private(set) var turn = 0

    init(library: Library) {
        self.library = library
        let held = library.kept.last("activity", as: ActivityList.self)
        changes = held?.activities
        next = held?.next
    }

    var isFiltered: Bool { place != nil || role != nil }

    /// "Encyclopedia · by the Publicist", of a log that is not all of it.
    var chosen: String {
        [place?.words, role?.by].compactMap { $0 }.joined(separator: " · ")
    }

    func show(_ place: ChangedPlace?, by role: ActivityRole?) async {
        guard place != self.place || role != self.role else { return }
        self.place = place
        self.role = role
        changes = nil
        next = nil
        hasMore = false
        isCutShort = false
        failure = nil
        await load()
    }

    func load() async {
        begin()
        let mine = turn
        do {
            let found: ActivityList
            if isFiltered {
                found = try await library.api.activity(about: place, by: role)
            } else {
                found = try await library.read("activity") { try await library.api.activity() }
            }
            guard mine == turn else { return }
            take(found)
            failure = nil
        } catch let failure as Failure {
            guard mine == turn else { return }
            // Of the choice, what the log as it was last read holds.
            if failure.isOffline, changes == nil, isFiltered {
                changes = library.kept.last("activity", as: ActivityList.self)?.activities.filter(isChosen)
            }
            self.failure = failure
        } catch {}
    }

    private func begin() {
        turn += 1
        isReadingMore = false
    }

    /// The first page again. What was read further back stays where the two meet, so that the log
    /// is where it was when the member comes back from what a change was made to.
    private func take(_ found: ActivityList) {
        let ids = Set(found.activities.map(\.id))
        let older: [Activity]
        if let last = found.activities.last, let changes, changes.contains(where: { $0.id == last.id }) {
            older = changes.filter { $0.createdAt <= last.createdAt && !ids.contains($0.id) }
        } else {
            older = []
        }
        changes = found.activities + older
        if older.isEmpty { next = found.next }
        isCutShort = isCutShort && !older.isEmpty
        hasMore = next != nil && !isCutShort
    }

    func more() async {
        guard let before = next, !isReadingMore else { return }
        isReadingMore = true
        let mine = turn
        defer { if mine == turn { isReadingMore = false } }
        do {
            let found = try await library.api.activity(about: place, by: role, before: before)
            guard mine == turn else { return }
            let there = Set(changes?.map(\.id) ?? [])
            changes = (changes ?? []) + found.activities.filter { !there.contains($0.id) }
            // One that comes twice would never end.
            next = found.next == before ? nil : found.next
            hasMore = next != nil
        } catch is Failure {
            guard mine == turn else { return }
            isCutShort = true
            hasMore = false
        } catch {}
    }

    /// Asks for the rest again.
    func again() {
        isCutShort = false
        hasMore = next != nil
    }

    /// Reads back to a change. Whether the log holds it.
    func find(_ id: String) async -> Bool {
        for _ in 0..<Self.farthest {
            if changes?.contains(where: { $0.id == id }) == true { return true }
            guard hasMore, !Task.isCancelled else { return false }
            await more()
        }
        return changes?.contains { $0.id == id } == true
    }

    /// Takes a change back, which only the API can, and brings the library on the phone in step.
    func undo(_ change: Activity) async throws {
        guard undoing.insert(change.id).inserted else { return }
        defer { undoing.remove(change.id) }
        let undone: Activity
        do {
            undone = try await library.api.takeBack(change.id)
        } catch let failure as Failure where failure.isOffline {
            throw Failure(
                words: String(localized: "Undo needs a connection. Try again when you are online."),
                status: nil)
        }
        begin()
        if let at = changes?.firstIndex(where: { $0.id == change.id }) { changes?[at] = undone }
        keep(undone)
        await library.sync()
    }

    /// The log that is read without a connection says so too.
    private func keep(_ undone: Activity) {
        guard library.me != nil, var held = library.kept.last("activity", as: ActivityList.self),
            let at = held.activities.firstIndex(where: { $0.id == undone.id })
        else { return }
        held.activities[at] = undone
        try? library.kept.keep(held, as: "activity")
    }

    private func isChosen(_ change: Activity) -> Bool {
        (place == nil || ChangedPlace(of: change.targetType) == place)
            && (role == nil || change.role == role)
    }
}

/// One row of the log: a change, or several of one kind to one thing on one day (decision 824).
struct ChangeGroup: Identifiable {
    /// As many of them as are one row.
    static let foldsFrom = 3

    var id: String
    /// What the row says: the change's own line, or what the folded ones have in common.
    var words: String
    /// Newest first.
    var changes: [Activity]

    var isFold: Bool { changes.count >= Self.foldsFrom }
}

struct ChangeDay: Identifiable {
    /// When the day began.
    var id: Date
    var groups: [ChangeGroup]
}

/// The log by day, as it comes. Several changes of one kind to one thing are where the newest of
/// them stands.
func changeDays(_ changes: [Activity], calendar: Calendar = .current) -> [ChangeDay] {
    var days: [(start: Date, changes: [Activity])] = []
    for change in changes {
        let start = calendar.startOfDay(for: Date(timeIntervalSince1970: change.createdAt / 1000))
        if days.last?.start == start {
            days[days.count - 1].changes.append(change)
        } else {
            days.append((start, [change]))
        }
    }
    return days.map { day in
        let kinds = Dictionary(grouping: day.changes) { "\($0.action):\($0.targetType):\($0.targetId)" }
        var done: Set<String> = []
        let groups = day.changes.compactMap { change -> ChangeGroup? in
            let kind = "\(change.action):\(change.targetType):\(change.targetId)"
            guard let same = kinds[kind], same.count >= ChangeGroup.foldsFrom else {
                return ChangeGroup(id: change.id, words: heard(change.summary), changes: [change])
            }
            guard done.insert(kind).inserted else { return nil }
            return ChangeGroup(
                id: "\(day.start.timeIntervalSince1970):\(kind)",
                words: inCommon(same.map { heard($0.summary) }),
                changes: same)
        }
        return ChangeDay(id: day.start, groups: groups)
    }
}

/// What several lines about one kind of change share: `Revised “Agent scaffolding”` of revisions
/// that each name another section. Cut at a whole word, and the newest line when they share too
/// little to say what was done (`commonSummary` in the web app).
func inCommon(_ lines: [String]) -> String {
    guard let first = lines.first else { return "" }
    var shared = first[...]
    for line in lines.dropFirst() {
        shared = shared.prefix(zip(shared, line).prefix { $0 == $1 }.count)
    }
    let isCut = lines.contains { line in
        line.dropFirst(shared.count).first.map { !$0.isWhitespace } ?? false
    }
    if isCut {
        while let last = shared.last, !last.isWhitespace { shared.removeLast() }
    }
    while let last = shared.last, last.isWhitespace || "(,:;·–-".contains(last) { shared.removeLast() }
    // A name cut inside its quotation marks says the wrong thing.
    let isWhole = shared.count { $0 == "“" } == shared.count { $0 == "”" }
    return isWhole && shared.split(separator: " ").count >= 2 ? String(shared) : first
}

extension ActivityRole {
    /// As the filter says it.
    var by: String {
        switch self {
        case .librarian: String(localized: "by the Librarian")
        case .publicist: String(localized: "by the Publicist")
        case .assistant: String(localized: "by assistants")
        case .owner: String(localized: "by you")
        default: rawValue
        }
    }

    static let all: [ActivityRole] = [.librarian, .publicist, .assistant, .owner]
}

extension Activity {
    /// Who made the change: a role, an assistant of the member's, the browser's agent, or the member,
    /// whose one line is a page shared with the admin.
    var actor: String {
        if role == .owner { return String(localized: "You") }
        switch origin?.via {
        case "webmcp": return String(localized: "The browser’s agent (WebMCP)")
        case "mcp":
            return String(
                localized: "\(origin?.clientName ?? String(localized: "An assistant")) (connected assistant)")
        case "comment": return String(localized: "Librarian, as you asked in a comment")
        case "chat": return String(localized: "Librarian, as you asked in Chat")
        default: break
        }
        switch role {
        case .assistant:
            return String(localized: "\(String(localized: "An assistant")) (connected assistant)")
        case .publicist: return String(localized: "Publicist")
        default: return String(localized: "Librarian")
        }
    }

    /// Pages that were revised because an item was deleted come back with the item, and not by
    /// themselves (decision 224).
    var canBeUndone: Bool { undoneAt == nil && action != "withdraw_sources" }
}
