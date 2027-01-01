import CoreSpotlight
import Testing

@testable import InkAndWit

/// The iPhone's own search itself, and not a stand-in for it (decision 1413).
struct PhoneSearchTests {
    private func found(_ field: String, _ word: String) async throws -> [String] {
        let query = CSSearchQuery(
            queryString: "\(field) == \"*\(word)*\"cd", queryContext: CSSearchQueryContext())
        var ids: [String] = []
        for try await result in query.results { ids.append(result.item.uniqueIdentifier) }
        return ids
    }

    /// It takes what it is told in its own time.
    private func settles(_ isSo: () async throws -> Bool) async throws {
        for _ in 0..<100 {
            if try await isSo() { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        #expect(try await isSo())
    }

    @Test func findsAWordOfASummaryAndTheNameOfAPageUntilSigningOut() async throws {
        let server = Server()
        server.save("spotlit")
        let library = server.library()
        await library.sync()
        try library.kept.keep(text: Data("{}".utf8), of: "spotlit", version: 1)
        try library.kept.keep(
            ItemEnrichment(
                itemId: "spotlit", summary: "Why quokkas smile", keyPoints: [], whyItMatters: nil,
                tags: [], topics: []), of: "spotlit")
        try library.kept.keep(
            [
                PageSummary(
                    id: "marsupials", kind: "topic", title: "Numbats", summary: "A Topic",
                    status: .active, itemId: nil, topicId: nil, revision: 1, unreadOnly: false,
                    updatedAt: 1)
            ], as: "pages")
        let search = PhoneSearch(SystemIndex())
        search.tell(library.kept)
        await search.running?.value
        try await settles { try await found("contentDescription", "quokkas") == ["spotlit"] }
        try await settles { try await found("title", "numbats") == ["page:marsupials"] }
        #expect(Findable.place(of: "page:marsupials") == .page("marsupials"))

        search.clear()
        await search.running?.value
        try await settles { try await found("contentDescription", "quokkas").isEmpty }
        try await settles { try await found("title", "numbats").isEmpty }
    }
}
