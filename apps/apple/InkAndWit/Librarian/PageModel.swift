import Foundation

/// One page of the Encyclopedia as it is read, with the comments on it.
@Observable
final class PageModel {
    let id: String
    private let library: Library
    private(set) var page: Page?
    private(set) var failure: Failure?
    /// Only the last question's answer is shown.
    private var asked = 0

    init(id: String, library: Library) {
        self.id = id
        self.library = library
    }

    private var name: String { "page:\(id)" }

    /// Opens the page: from the phone at once, and then as the API has it.
    func load() async {
        if page == nil { page = library.kept.last(name, as: Page.self) }
        await refresh()
    }

    func refresh() async {
        do { try await read() } catch let failure as Failure {
            self.failure = failure
            // It is gone, so it is not kept to be shown as if it were there.
            if failure.status == 404 {
                page = nil
                library.kept.forget(name)
            }
        } catch {}
    }

    /// Says that the page is on the screen, which one that was only read ahead is not. It is a count
    /// of the app's use, so one that cannot be sent is let go.
    func opened() async {
        guard page != nil else { return }
        try? await library.api.opened(page: id)
    }

    private func read() async throws {
        asked += 1
        let mine = asked
        let found = try await library.read(name) { try await library.api.page(id) }
        guard mine == asked else { return }
        page = found
        failure = nil
    }

    // MARK: Comments and notes, which need a connection

    /// The comments the Librarian did not answer yet.
    var waiting: [String] { page?.comments.filter { $0.state != .answered }.map(\.id) ?? [] }

    /// Looks for the Librarian's answer for a few minutes, while the page is open.
    func watch() async {
        guard !waiting.isEmpty else { return }
        for _ in 0..<100 {
            guard (try? await Task.sleep(for: .seconds(3))) != nil else { return }
            try? await read()
        }
    }

    func comment(_ comment: NewComment) async throws {
        try await library.api.comment(on: id, comment)
        await refresh()
    }

    func reply(to comment: PageComment, _ words: String) async throws {
        try await library.api.reply(to: comment.id, words)
        await refresh()
    }

    /// Puts an item back that the Librarian moved for a comment.
    func undo(_ move: CommentMove) async throws {
        try await library.api.undo(move.activityId)
        await refresh()
        await library.sync()
    }

    /// Writes a note on the page, or removes it when nothing is left of it.
    func write(_ words: String, over note: Note?) async throws {
        if let note {
            if words.isEmpty {
                try await library.api.removeNote(note.id)
            } else {
                try await library.api.editNote(note.id, words)
            }
        } else if !words.isEmpty {
            try await library.api.addNote(to: id, words)
        }
        await refresh()
    }
}

/// A source of a page, under the number it has in the text.
struct PageSource: Identifiable, Equatable {
    var number: Int
    /// `highlight:<id>` and the like, as the text names it.
    var id: String
    /// None when the library holds it no longer.
    var citation: PageCitation?
}

/// What a page cites of one item: the item itself, and passages of it.
struct SourceGroup: Identifiable {
    var id: String
    var sources: [PageSource]

    var title: String {
        sources.lazy.compactMap { $0.citation?.title }.first ?? String(localized: "No longer in the library")
    }
    var passages: [PageSource] { sources.filter { $0.citation.map { $0.type != .item } ?? false } }
}

/// The pages that are the same thing to a page: what supports it, what it is part of.
struct LinkGroup {
    var name: String
    var links: [PageLink]
}

extension Page {
    /// The sources in the order they are first cited, as the text numbers them
    /// (`pageLines` in packages/reader/src/page.ts): a figure is a line of its own, and what stands
    /// in a heading is drawn as it is.
    var sources: [PageSource] {
        let held = Dictionary(
            citations.map { ("\($0.type.rawValue):\($0.id)", $0) }, uniquingKeysWith: { first, _ in first })
        var found: [PageSource] = []
        func cite(_ key: String) {
            guard !found.contains(where: { $0.id == key }) else { return }
            found.append(PageSource(number: found.count + 1, id: key, citation: held[key]))
        }
        for raw in body.split(whereSeparator: \.isNewline) {
            let line = raw.trimmingCharacters(in: .whitespaces)
                .replacing(/\*\*(.+?)\*\*/) { $0.output.1 }
            if let figure = line.wholeMatch(of: /\[figure:([A-Za-z0-9\-]+)\]/) {
                // A figure of what is gone is not drawn, and has no number.
                let key = "highlight:\(figure.output.1)"
                if held[key]?.capture != nil { cite(key) }
            } else if line.prefixMatch(of: /#{1,6}\s/) == nil {
                for match in line.matches(of: /\[(item|highlight|note):([A-Za-z0-9\-]+)\]/) {
                    cite("\(match.output.1):\(match.output.2)")
                }
            }
        }
        return found
    }

    /// Its headings in order, as the page draws them (`pageLines` in packages/reader/src/page.ts).
    var headings: [String] {
        body.split(whereSeparator: \.isNewline).compactMap { raw in
            let line = raw.trimmingCharacters(in: .whitespaces)
                .replacing(/\*\*(.+?)\*\*/) { $0.output.1 }
            return line.wholeMatch(of: /#{1,6} (.*)/).map { String($0.output.1).trimmed }
        }
    }

    /// Those sources by their item: a page that cites thirty passages of eight items has eight.
    var sourceGroups: [SourceGroup] {
        sources.reduce(into: []) { groups, source in
            let id = source.citation?.itemId.map { "item:\($0)" } ?? source.id
            if let at = groups.firstIndex(where: { $0.id == id }) {
                groups[at].sources.append(source)
            } else {
                groups.append(SourceGroup(id: id, sources: [source]))
            }
        }
    }

    /// The pages it is linked to, by what they are to it.
    var related: [LinkGroup] {
        links.reduce(into: []) { groups, link in
            let name = link.words
            if let at = groups.firstIndex(where: { $0.name == name }) {
                groups[at].links.append(link)
            } else {
                groups.append(LinkGroup(name: name, links: [link]))
            }
        }
    }

    /// The line under its title.
    var byline: String {
        "\(kindWords(kind)) · \(String(localized: "revision \(revision)")) · \(age(of: updatedAt))"
    }

    /// What is to be known before it is read.
    var standing: String? {
        if status == .retired {
            return mergedInto == nil
                ? String(localized: "This page is retired: nothing in the library supports it any more.")
                : String(localized: "This page is retired: it was merged into another page.")
        }
        return unreadOnly
            ? String(
                localized:
                    "Everything this page cites is still unread or in the Archive: it is a first sketch.")
            : nil
    }
}

extension PageLink {
    /// How the relation reads from this page's end (#384).
    var words: String {
        let isOut = direction == "out"
        switch relation.key {
        case "supports": return isOut ? String(localized: "Supports") : String(localized: "Supported by")
        case "contradicts":
            return isOut ? String(localized: "Contradicts") : String(localized: "Contradicted by")
        case "extends": return isOut ? String(localized: "Extends") : String(localized: "Extended by")
        case "example_of": return isOut ? String(localized: "Example of") : String(localized: "Examples")
        case "implements":
            return isOut ? String(localized: "Implements") : String(localized: "Implemented by")
        case "part_of": return isOut ? String(localized: "Part of") : String(localized: "Parts")
        case "made_by": return isOut ? String(localized: "Made by") : String(localized: "Makes")
        case "links_to": return isOut ? String(localized: "Links to") : String(localized: "Linked from")
        default:
            let name = heard(relation.name).firstLarge
            return isOut ? name : String(localized: "\(name) this page")
        }
    }
}

extension PageCitation {
    /// What it says, when it is a passage or a capture.
    var said: String? {
        if let quote, !quote.isEmpty { return quote }
        return capture?.description
    }

    /// Where it is and when it was true: "Reading · published 12 Nov 2024".
    var standing: String {
        [shelf?.words, asOf?.words].compactMap { $0 }.joined(separator: " · ")
    }

    /// The item, at the highlight, or at the one a note is on.
    func place(in kept: Kept) -> LibraryPlace? {
        guard let itemId else { return nil }
        switch type {
        case .highlight: return .item(itemId, at: id)
        case .note:
            let note = kept.notes(itemId).first { $0.id == id }
            return .item(itemId, at: note?.targetType == .highlight ? note?.targetId : nil)
        default: return .item(itemId)
        }
    }
}

extension CitationAsOf {
    var words: String {
        let date = try? Date(day.prefix(10), strategy: .iso8601.year().month().day())
        let when = date?.formatted(date: .abbreviated, time: .omitted) ?? day
        return "\(["published", "written"].contains(basis) ? basis : "saved") \(when)"
    }
}
