import Foundation
import Testing

@testable import InkAndWit

struct SearchTests {
    private static let found = """
        {"results":[{"kind":"item","id":"a","itemId":"a","title":"Item a","snippet":"","matchedBy":[],"score":1}],\
        "meaning":true}
        """

    /// Three items, one of them a video, with a Topic and a Collection that hold two each.
    private func filled() -> Server {
        let server = Server()
        for (at, id) in ["a", "b", "c"].enumerated() { server.save(id, title: "Trees \(id)", created: Double(at)) }
        server.items["b"]?.type = .video
        func list(_ ids: [String]) -> String {
            String(decoding: try! JSONEncoder().encode(ids.map { server.items[$0]! }), as: UTF8.self)
        }
        let (topic, collection) = (list(["a", "b"]), list(["b", "c"]))
        server.instead = { asked in
            switch asked.path {
            case "/search": (Self.found, 200)
            case "/topics":
                (#"{"topics":[{"id":"t1","name":"Urban trees","description":"","items":2}]}"#, 200)
            case "/topics/t1":
                (#"{"topic":{"id":"t1","name":"Urban trees","description":""},"items":\#(topic)}"#, 200)
            case "/collections":
                (
                    #"""
                    {"collections":[{"id":"c1","name":"Talk: shade","notForPublication":false,"createdAt":1,\#
                    "updatedAt":1,"itemCount":2}],"suggested":[]}
                    """#, 200
                )
            case "/collections/c1":
                (
                    #"""
                    {"collection":{"id":"c1","name":"Talk: shade","notForPublication":false,"createdAt":1,\#
                    "updatedAt":1},"items":\#(collection)}
                    """#, 200
                )
            default: nil
            }
        }
        return server
    }

    private let topic = SearchPlace(id: "t1", name: "Urban trees")
    private let collection = SearchPlace(id: "c1", name: "Talk: shade")

    private func ids(_ model: SearchModel, _ library: Library) -> [String] { model.shown(library).map(\.id) }

    @Test func asksForWhatTheSearchIsNarrowedTo() async {
        let server = filled()
        let library = server.library()
        let model = SearchModel()
        model.ask = SearchAsk(words: " trees ", kind: .highlight, type: .video, topic: topic, collection: collection)
        #expect(model.ask.narrowedTo == ["Highlights", "Videos", "Urban trees", "Talk: shade"])
        await model.search(library)
        let query = URLComponents(string: "?" + (server.asked.last?.query ?? ""))?.queryItems ?? []
        #expect(
            Dictionary(uniqueKeysWithValues: query.map { ($0.name, $0.value) })
                == ["q": "trees", "kind": "highlight", "type": "video", "topic": "t1", "collection": "c1"])
        #expect(ids(model, library) == ["a"])
        #expect(model.ask.wide == SearchAsk(words: " trees "))
    }

    @Test func offersWhatTheWordsAreTheNameOf() async {
        let library = filled().library()
        let model = SearchModel()
        await model.readPlaces(library)
        model.ask.words = "tree"
        #expect(model.offers == [.topic(topic)])
        model.ask.words = "VIDEO"
        #expect(model.offers == [.type(.video)])
        model.take(.type(.video))
        #expect(model.ask == SearchAsk(type: .video))
        model.ask.tokens = [.type(.video), .type(.pdf), .collection(collection)]
        #expect(model.ask.tokens == [.type(.pdf), .collection(collection)], "one of each sort")
        model.ask.words = "s"
        #expect(model.offers.isEmpty, "one letter is no name")
    }

    @Test func notesStandInTheFieldAndTheOtherKindsUnderIt() {
        var ask = SearchAsk(words: "trees", kind: .highlight)
        ask.isOfNotes = false
        #expect(ask.scope == .highlight && ask.tokens.isEmpty)
        ask.tokens = [.notes, .topic(topic)]
        #expect(ask.kind == .note && ask.scope == nil)
        #expect(ask.narrowedTo == ["Notes", topic.name])
        ask.scope = nil
        #expect(ask.tokens == [.notes, .topic(topic)])
        ask.tokens = [.topic(topic)]
        #expect(ask.kind == nil)
        ask.isOfNotes = true
        ask.scope = .page
        #expect(ask.kind == .page && ask.tokens == [.topic(topic)])
    }

    @Test func withoutWordsItListsWhatIsThere() async {
        let server = filled()
        let library = server.library()
        await library.sync()
        let model = SearchModel()
        model.ask = SearchAsk(type: .video)
        await model.search(library)
        #expect(ids(model, library) == ["b"])
        model.ask = SearchAsk(topic: topic)
        await model.search(library)
        #expect(ids(model, library) == ["a", "b"])
        model.ask.collection = collection
        await model.search(library)
        #expect(ids(model, library) == ["b"], "in both")
        model.ask.type = .article
        await model.search(library)
        #expect(ids(model, library).isEmpty)
        #expect(!SearchAsk(kind: .highlight, type: .video).isAsked)
        server.isAway = true
        model.ask = SearchAsk(topic: topic)
        await model.search(library)
        #expect(model.reach == .needsConnection)
        #expect(ids(model, library).isEmpty)
    }

    @Test func offlineAKindStillHolds() async {
        let server = filled()
        let library = server.library()
        await library.sync()
        server.isAway = true
        let model = SearchModel()
        model.ask.words = "trees"
        await model.search(library)
        #expect(model.reach == .phone)
        #expect(Set(ids(model, library)) == ["a", "b", "c"])
        model.ask.type = .video
        await model.search(library)
        #expect(ids(model, library) == ["b"])
        model.ask.kind = .note
        await model.search(library)
        #expect(ids(model, library).isEmpty)
        #expect(model.reach == .phone)
        model.ask = SearchAsk(words: "trees", collection: collection)
        await model.search(library)
        #expect(model.reach == .needsConnection)
        #expect(model.failure == nil)
    }

    @Test func theLastSearchesKeepWhatTheyWereNarrowedTo() async throws {
        let library = filled().library()
        await library.refresh()
        let kept = library.kept
        try kept.keep(["trees", "undo"], as: "searches")
        #expect(kept.searches == [SearchAsk(words: "trees"), SearchAsk(words: "undo")], "kept by an earlier version")
        try kept.remember(search: SearchAsk(words: "Trees", topic: topic))
        #expect(kept.searches.first == SearchAsk(words: "Trees", topic: topic))
        #expect(kept.searches.count == 3, "narrowed, it is another search")
        try kept.remember(search: SearchAsk(words: "trees", topic: topic))
        #expect(kept.searches.count == 3)
        kept.forget(search: SearchAsk(words: "trees", topic: topic))
        #expect(kept.searches.map(\.words) == ["trees", "undo"])
    }
}
