import Foundation
import Testing

@testable import InkAndWit

struct DetailsTests {
    private func link(
        _ id: String, _ source: LinkEnd, _ target: LinkEnd, _ key: String = "extends"
    ) -> ItemLink {
        ItemLink(
            id: id, source: source, target: target,
            relation: LinkRelation(key: key, name: key.replacingOccurrences(of: "_", with: " ")),
            explanation: "They speak of one thing.", evidence: LinkEvidence(source: "", target: "So it is."),
            confidence: 0.8, decidedBy: "decision", dismissed: false, createdAt: 1)
    }

    private func end(_ type: LinkEndType, _ id: String, of item: String? = nil) -> LinkEnd {
        LinkEnd(type: type, id: id, itemId: type == .item ? id : item, title: "End \(id)", quote: "")
    }

    private func text(_ value: some Encodable) throws -> String {
        String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
    }

    private func topic(_ id: String) -> Topic { Topic(id: id, name: "Topic \(id)", description: "") }

    /// An item with two Topics, of which one has a page, and two links.
    private func server() throws -> Server {
        let server = Server()
        server.save("a")
        let details = try text(
            ItemEnrichment(
                itemId: "a", summary: "In short", keyPoints: [], whyItMatters: nil,
                tags: [ItemTag(id: "t", name: "undo")], topics: [topic("one"), topic("two")]))
        let page = PageSummary(
            id: "p", kind: "topic", title: "Topic one", summary: "", status: .active, itemId: nil,
            topicId: "one", revision: 1, unreadOnly: false, updatedAt: 1)
        let index = try text(
            EncyclopediaIndex(
                kinds: [], topics: [EncyclopediaIndexTopics(page: page, items: 1, pages: [])],
                recent: [], total: 1))
        let links = try text(
            LinkList(links: [
                link("l1", end(.highlight, "h", of: "a"), end(.item, "b")),
                link("l2", end(.item, "c"), end(.item, "a"), "links_to"),
            ]))
        server.instead = {
            switch "\($0.method) \($0.path)" {
            case "GET /items/a/enrichment": (details, 200)
            case "GET /encyclopedia": (index, 200)
            case "GET /items/a/links": (links, 200)
            case "PATCH /links/l1": ("", 204)
            case "PATCH /links/l2": (#"{"error":"not found"}"#, 404)
            default: nil
            }
        }
        return server
    }

    private func signedIn(_ server: Server) async -> Library {
        let library = server.library()
        await library.sync()
        return library
    }

    @Test func aTopicLeadsToItsPageAndWhatWasReadIsThereWithoutAConnection() async throws {
        let server = try server()
        let library = await signedIn(server)
        let details = DetailsModel(id: "a", library: library)
        #expect(details.links.isEmpty)
        // The details are kept with the text they are read beside.
        _ = try await library.text("a")
        await details.load()
        #expect(details.page(of: topic("one")) == "p")
        #expect(details.page(of: topic("two")) == nil)
        #expect(details.links.map(\.id) == ["l1", "l2"])

        server.isAway = true
        let later = DetailsModel(id: "a", library: library)
        #expect(later.enrichment?.tags.map(\.name) == ["undo"], "there before it is asked for")
        await later.load()
        #expect(later.page(of: topic("one")) == "p")
        #expect(later.links.map(\.id) == ["l1", "l2"])
        #expect(DetailsModel(id: "b", library: library).links.isEmpty)
    }

    @Test func aLinkIsReadFromTheItemItIsShownAt() {
        let to = link("l", end(.item, "a"), end(.page, "p"), "links_to")
        #expect(to.other(than: "a").id == "p")
        #expect(to.words(from: "a") == "links to")
        #expect(to.passages == ["So it is."])
        let from = link("l", end(.highlight, "h", of: "b"), end(.item, "a"), "links_to")
        #expect(from.other(than: "a").id == "h")
        #expect(from.words(from: "a") == "linked from")
    }

    @Test func aDismissedLinkStaysAwayAndUndoPutsItBackWhereItWas() async throws {
        let server = try server()
        let library = await signedIn(server)
        let details = DetailsModel(id: "a", library: library)
        await details.load()
        let first = try #require(details.links.first)
        server.isAway = true
        await #expect(throws: Failure.unreachable) { try await details.dismiss(first) }
        #expect(details.links.count == 2, "it needs a connection")

        server.isAway = false
        try await details.dismiss(first)
        #expect(server.changes.last?.body["dismissed"] as? Bool == true)
        #expect(DetailsModel(id: "a", library: library).links.map(\.id) == ["l2"])
        try await details.bringBack(first, at: 0)
        #expect(server.changes.last?.body["dismissed"] as? Bool == false)
        #expect(details.links.map(\.id) == ["l1", "l2"])
        // Gone on the web already: nothing is left to dismiss.
        try await details.dismiss(details.links[1])
        #expect(details.links.map(\.id) == ["l1"])
    }

    @Test func whatAnItemIsKeptFromIsSetOfflineAndSentOnce() async throws {
        let server = Server()
        server.save("a")
        let library = await signedIn(server)
        let model = ItemModel(id: "a", library: library)
        model.read()
        server.isAway = true
        try model.hold(from: .processing, true)
        try model.hold(from: .publication, true)
        try model.hold(from: .publication, false)
        try model.hold(from: .publication, true)
        #expect(model.item?.doNotProcess == true)
        #expect(model.item?.notForPublication == true)
        #expect(library.unsent == 2, "the last choice of each, and signing out asks about them")
        server.isAway = false
        await library.sync()
        #expect(server.changes.map { "\($0.method) \($0.path)" } == ["PATCH /items/a", "PATCH /items/a"])
        #expect(server.changes.map { Array($0.body.keys) } == [["doNotProcess"], ["notForPublication"]])
        #expect(server.changes.allSatisfy { Int($0.headers["Change-Age"] ?? "") != nil })
        #expect(library.unsent == 0)
        #expect(server.items["a"]?.doNotProcess == true)
    }

    @Test func aLaterChoiceMadeElsewhereWins() async throws {
        let server = Server()
        server.save("a")
        let library = await signedIn(server)
        server.isAway = true
        try library.make(.hold(item: "a", from: .processing, isOn: true))
        // The API holds the late one to the later one, and answers with the item as it is.
        let now = try text(server.items["a"])
        server.instead = { $0.method == "PATCH" ? (now, 200) : nil }
        server.isAway = false
        #expect(library.kept.item("a")?.doNotProcess == true)
        await library.sync()
        #expect(library.kept.item("a")?.doNotProcess == false)
        #expect(library.unsent == 0)
    }

    @Test func aPageIsSharedWithTheAdminAndNoLonger() async throws {
        let server = Server()
        server.save("a")
        let shared = try text(
            ItemReportState(
                report: ItemReport(id: "r", note: "No pictures", createdAt: 1, until: 2, openedAt: nil)))
        server.instead = {
            guard $0.path == "/items/a/report" else { return nil }
            return $0.method == "POST" ? (shared, 200) : (#"{"report":null}"#, 200)
        }
        let sharing = Sharing(item: "a", api: server.library().api)
        await sharing.load()
        #expect(sharing.report == nil)
        server.isAway = true
        await #expect(throws: Failure.unreachable) { try await sharing.share("No pictures") }
        #expect(sharing.report == nil)
        server.isAway = false
        try await sharing.share("  No pictures ")
        #expect(server.changes.last?.body["note"] as? String == "No pictures")
        #expect(sharing.report?.id == "r")
        try await sharing.stop()
        #expect(sharing.report == nil)
        #expect(Sharing.fitting(String(repeating: "👩‍👩‍👧", count: 400)).utf16.count <= Sharing.noteLimit)
    }
}
