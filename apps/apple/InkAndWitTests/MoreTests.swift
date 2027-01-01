import Foundation
import Testing

@testable import InkAndWit

/// Collections, the Writing desk, Deleted and Membership.
struct MoreTests {
    private func text(_ value: some Encodable) throws -> String {
        String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
    }

    private func say(_ value: some Encodable, _ status: Int) -> (String, Int) {
        ((try? text(value)) ?? "", status)
    }

    private func draft(
        _ id: String = "d", _ body: String = "First.", at version: Double = 1,
        citations: [DraftCitation] = []
    ) -> Draft {
        Draft(
            id: id, pitchId: nil, format: .linkedin, topic: "Logs", title: "Logs", body: body,
            citations: citations, publishedAt: nil, publishedUrl: nil, createdAt: 1,
            updatedAt: version)
    }

    private func source(_ id: String, owner: Bool = false) -> DraftCitation {
        DraftCitation(
            type: owner ? .note : .highlight, id: id, itemId: "a", title: "Source \(id)",
            url: "https://example.com/\(id)", quote: "q", note: owner ? "mine" : nil, owner: owner,
            publishable: true)
    }

    /// The API's drafts, which refuse words written on an old version.
    private final class Desk {
        var drafts: [String: Draft] = [:]
        var made = 0
    }

    private func signedIn(_ server: Server, _ desk: Desk) async throws -> Library {
        server.instead = { asked in
            let parts = asked.path.split(separator: "/").map(String.init)
            guard parts.first == "drafts" else { return nil }
            switch (asked.method, parts.count) {
            case ("GET", 1):
                return self.say(DraftList(drafts: desk.drafts.values.sorted { $0.id < $1.id }), 200)
            case ("GET", _): return desk.drafts[parts[1]].map { self.say($0, 200) } ?? ("{}", 404)
            case ("POST", 1):
                desk.made += 1
                var made = self.draft("made-\(desk.made)", asked.body["body"] as? String ?? "", at: 50)
                made.title = asked.body["title"] as? String ?? ""
                desk.drafts[made.id] = made
                return self.say(made, 201)
            case ("PATCH", _):
                guard var draft = desk.drafts[parts[1]] else { return ("{}", 404) }
                guard draft.updatedAt == asked.body["basedOn"] as? Double else {
                    return (#"{"error":"changed"}"#, 409)
                }
                draft.title = asked.body["title"] as? String ?? ""
                draft.body = asked.body["body"] as? String ?? ""
                draft.updatedAt += 1
                desk.drafts[draft.id] = draft
                return self.say(draft, 200)
            case ("DELETE", _): return ("", desk.drafts.removeValue(forKey: parts[1]) == nil ? 404 : 204)
            default: return nil
            }
        }
        let library = server.library()
        await library.refresh()
        return library
    }

    // MARK: Drafts

    @Test func aDraftIsDeletedWithTheWordsThatWaited() async throws {
        let (server, desk) = (Server(), Desk())
        desk.drafts = ["d": draft(), "e": draft("e")]
        let library = try await signedIn(server, desk)
        let list = DeskModel(library: library)
        await list.load()
        let model = DraftModel(id: "d", library: library)
        model.text = "Second."
        server.isAway = true
        try model.save()
        await #expect(throws: Failure.self) { try await list.remove(self.draft()) }
        #expect(list.drafts?.count == 2, "it stays until the API has deleted it")
        server.isAway = false
        try await list.remove(draft())
        #expect(desk.drafts.keys.sorted() == ["e"])
        #expect(list.drafts?.map(\.id) == ["e"])
        #expect(library.unsent == 0)
        // Another device was first.
        desk.drafts = [:]
        try await list.remove(draft("e"))
        #expect(list.drafts?.isEmpty == true)
    }

    @Test func whatWasLookedForStandsOut() {
        let found = marked("Café culture, and a cafe.", "cafe a")
        let strong = found.runs.filter { $0.font != nil }.map { String(found[$0.range].characters) }
        #expect(strong == ["Café", "cafe"])
        #expect(String(found.characters) == "Café culture, and a cafe.")
    }

    @Test func whatIsWrittenWithoutAConnectionIsSentLater() async throws {
        let (server, desk) = (Server(), Desk())
        desk.drafts["d"] = draft()
        let library = try await signedIn(server, desk)
        let model = DraftModel(id: "d", library: library)
        await model.load()
        #expect(model.text == "First.")
        server.isAway = true
        model.text = "Second."
        try model.save()
        await library.sync()
        model.text = "Third."
        try model.save()
        await library.sync()
        #expect(library.unsent > 0, "signing out asks about it")
        #expect(DraftModel(id: "d", library: library).text == "Third.")
        #expect(DeskModel(library: library).drafts?.first?.body == "Third.")
        server.isAway = false
        await library.sync()
        #expect(desk.drafts["d"]?.body == "Third.")
        #expect(desk.made == 0, "its own words are never another device's")
        #expect(library.unsent == 0)
        model.text = "Fourth."
        try model.save()
        await library.sync()
        #expect(desk.drafts["d"]?.body == "Fourth.")
        #expect(desk.made == 0)
    }

    @Test func wordsWrittenOnAnOldVersionBecomeADraftOfTheirOwn() async throws {
        let (server, desk) = (Server(), Desk())
        desk.drafts["d"] = draft()
        let library = try await signedIn(server, desk)
        var said: [String] = []
        library.say = { said.append($0) }
        let model = DraftModel(id: "d", library: library)
        await model.load()
        desk.drafts["d"] = draft("d", "From the web.", at: 9)
        model.text = "From the phone."
        try model.save()
        await library.sync()
        #expect(desk.drafts["d"]?.body == "From the web.")
        #expect(desk.drafts["made-1"]?.body == "From the phone.")
        #expect(said.count == 1)
        model.follow()
        #expect(model.id == "made-1")
        #expect(model.text == "From the phone.")
        model.text = "From the phone, and on."
        try model.save()
        await library.sync()
        #expect(desk.drafts["made-1"]?.body == "From the phone, and on.")
        #expect(desk.made == 1)
        #expect(DraftModel(id: "d", library: library).text == "From the web.")
    }

    @Test func aDraftThatIsGoneElsewhereIsWrittenAgain() async throws {
        let (server, desk) = (Server(), Desk())
        desk.drafts["d"] = draft()
        let library = try await signedIn(server, desk)
        let model = DraftModel(id: "d", library: library)
        await model.load()
        desk.drafts = [:]
        model.text = "Still here."
        try model.save()
        await library.sync()
        #expect(desk.drafts.values.map(\.body) == ["Still here."])
        #expect(library.kept.drafts?.map(\.id) == ["made-1"])
    }

    @Test func wordsOfAnotherDeviceAreTakenWhereNothingWasWritten() async throws {
        let (server, desk) = (Server(), Desk())
        desk.drafts["d"] = draft()
        let library = try await signedIn(server, desk)
        let model = DraftModel(id: "d", library: library)
        await model.load()
        desk.drafts["d"] = draft("d", "From the web.", at: 9)
        await model.load()
        #expect(model.text == "From the web.")
        #expect(!model.isChanged)
    }

    @Test func aLongTitleAloneIsNoChange() async throws {
        let (server, desk) = (Server(), Desk())
        desk.drafts["d"] = draft()
        desk.drafts["d"]?.title = String(repeating: "a", count: 290)
        let model = DraftModel(id: "d", library: try await signedIn(server, desk))
        await model.load()
        #expect(!model.isChanged)
        model.title = "One\nline"
        #expect(model.isChanged)
        #expect(DraftModel.line(model.title) == "One line")
    }

    @Test func anArticlesTitleIsShownOnceAndKeptInItsText() async throws {
        let (server, desk) = (Server(), Desk())
        desk.drafts["d"] = draft("d", "# Calm\n\nIt asks little.", at: 1)
        desk.drafts["d"]?.title = "Calm"
        desk.drafts["d"]?.format = .article
        let library = try await signedIn(server, desk)
        let model = DraftModel(id: "d", library: library)
        await model.load()
        #expect(model.text == "It asks little.")
        #expect(!model.isChanged)
        model.title = "Calmer"
        try model.save()
        await library.sync()
        #expect(desk.drafts["d"]?.body == "# Calmer\n\nIt asks little.")
        model.format = .linkedin
        #expect(model.body == "It asks little.")
        desk.drafts["bare"] = draft("bare", "# Calm", at: 1)
        desk.drafts["bare"]?.title = "Calm"
        desk.drafts["bare"]?.format = .article
        let bare = DraftModel(id: "bare", library: library)
        await bare.load()
        #expect(bare.text.isEmpty && !bare.isChanged)
        bare.text = "It asks little."
        #expect(bare.body == "# Calm\n\nIt asks little.")
        #expect(DraftText.underTitle("# Calmer still\n\nText", "Calmer") == nil)
    }

    // MARK: A draft's text

    @Test func aMarkIsANumberInTheEditor() {
        let keys = ["highlight:h1", "note:n1"]
        let stored = "Keep a log [highlight:h1], always. [note:n1] [item:x]"
        let shown = DraftText.numbered(stored, keys)
        #expect(shown == "Keep a log [source\u{00A0}1], always. [source\u{00A0}2] [item:x]")
        #expect(DraftText.stored(shown, keys) == stored)
        #expect(DraftText.stored("Typed [source 2], [source 3]", keys) == "Typed [note:n1], [source 3]")
        #expect(!DraftText.isNumberable("I wrote [source 1]", keys))
        #expect(DraftText.isNumberable("I wrote [source 3]", keys))
    }

    @Test func whatLeavesHasNoMarks() {
        let body = "Keep a log [highlight:h1], always. [note:n1]\n---\nAnd [highlight:h1] read it."
        #expect(
            DraftText.leaving(.x, title: "Logs", body: body, citations: [])
                == "Keep a log, always.\n\nAnd read it.")
        let article = DraftText.leaving(
            .article, title: "Logs", body: "Keep a log [highlight:h1], always. [note:n1]",
            citations: [source("h1"), source("n1", owner: true)])
        #expect(
            article
                == "# Logs\n\nKeep a log [1], always.\n\nSources\n[1] Source h1: https://example.com/h1")
        #expect(DraftText.problem(.x, String(repeating: "a", count: 281)) != nil)
        #expect(DraftText.problem(.x, String(repeating: "a", count: 270) + " [highlight:h1234567]") == nil)
        #expect(DraftText.problem(.linkedin, String(repeating: "a", count: 3001)) != nil)
    }

    // MARK: Collections

    @Test func anItemsCollectionsAreSentWhole() async throws {
        let server = Server()
        let one = ListedCollection(
            id: "c1", name: "One", notForPublication: false, createdAt: 1, updatedAt: 1, itemCount: 1)
        var two = one
        two.id = "c2"
        two.name = "Two"
        let list = try text(CollectionList(collections: [one, two], suggested: ["c2"]))
        var now = ["c1"]
        server.instead = { asked in
            switch (asked.method, asked.path) {
            case ("GET", "/collections"): return (list, 200)
            case ("GET", "/items/a/collections"):
                return ((try? self.text(ItemCollections(collectionIds: now))) ?? "", 200)
            case ("PUT", "/items/a/collections"):
                now = asked.body["collectionIds"] as? [String] ?? []
                return ((try? self.text(ItemCollections(collectionIds: now))) ?? "", 200)
            default: return nil
            }
        }
        let model = ItemCollectionsModel(item: "a", library: server.library())
        await model.load()
        #expect(model.collections?.map(\.id) == ["c2", "c1"], "the suggested one first")
        await model.toggle("c2")
        #expect(now == ["c1", "c2"])
        await model.toggle("c1")
        #expect(now == ["c2"])
        server.isAway = true
        await model.toggle("c2")
        #expect(model.chosen == ["c2"], "it says what is so")
        #expect(model.failure == .unreachable)
    }

    // MARK: Deleted

    @Test func aRestoredItemLeavesDeletedAtOnce() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        await library.refresh()
        let item = try #require(library.kept.item("a"))
        let list = try text(ItemList(items: [item], next: nil))
        server.instead = { $0.path == "/items" && $0.method == "GET" ? (list, 200) : nil }
        let model = DeletedModel(library: library)
        await model.load()
        #expect(model.items?.count == 1)
        server.isAway = true
        try model.restore(item)
        #expect(model.items?.isEmpty == true)
        #expect(DeletedModel(library: library).items?.isEmpty == true)
        #expect(library.kept.waiting().map(\.edit) == [.restore(item: "a")])
    }

    // MARK: Membership

    @Test func onlyWhatWasChangedIsSent() async throws {
        let server = Server()
        let membership = """
            {"settings":{"interests":["a","b"],"exclusions":[],"boldness":"balanced",\
            "bulletinFrequency":"daily","recall":true,"pushNotifications":false,"connectors":{},\
            "publicist":{"formats":["x"],"pitchesPerWeek":3,"notes":""}},"rest":null,\
            "notes":"","connectorSections":[],"updatedAt":null}
            """
        server.instead = { $0.path == "/membership" ? (membership, 200) : nil }
        let model = SettingsModel(library: server.library())
        await model.load()
        #expect(!model.isChanged)
        #expect(model.change == MembershipChange())
        model.form.interests = "a\n\n b \nc"
        model.form.pitches = 0
        #expect(
            model.change
                == MembershipChange(
                    settings: .init(
                        interests: ["a", "b", "c"], publicist: .init(pitchesPerWeek: 0))))
        #expect(await model.save())
        let sent = server.changes.last?.body["settings"] as? [String: Any]
        #expect(sent?.keys.sorted() == ["interests", "publicist"])
        model.form.recall = false
        server.isAway = true
        #expect(await !model.save())
        #expect(model.refusal != nil)
        #expect(model.isChanged, "what was set stays on the screen")
        model.undo()
        #expect(!model.isChanged)
    }

    /// What is typed and not entered yet is saved with the rest.
    @Test func aRowOfTheMembersWordsEndsItsLine() {
        #expect(LineRows.text([]) == "")
        #expect(LineRows.text(["trees", "type"]) == "trees\ntype\n")
        #expect(LineRows.rows("trees\ntype\nin") == ["trees", "type"])
        #expect(LineRows.typed("trees\ntype\nin") == "in")
        #expect(LineRows.rows("").isEmpty)
        #expect(LineRows.typed("trees\n") == "")
    }

    @Test func aMemoryIsSaidToTheMember() {
        var memory = OwnerMemory(
            id: "m", kind: .task, body: "The owner has to send the owner's slides.",
            onDate: "2026-12-01", state: .current, supersededBy: nil, source: "chat", sourceId: nil,
            quote: nil, createdAt: 1, updatedAt: 1)
        #expect(memory.spoken == "You have to send your slides.")
        #expect(memory.meta(today: "2026-12-25").contains("Overdue since"))
        #expect(memory.meta(today: "2026-11-25").contains("Due "))
        memory.state = .done
        #expect(memory.meta(today: "2026-12-25").contains("Done"))
        #expect(OwnerMemory.date("2026-12-01").map(OwnerMemory.day) == "2026-12-01")
    }
}
