import Testing
import UIKit
import UniformTypeIdentifiers

@testable import InkAndWit

/// What the share sheet is handed by another app, read without `loadItem` (decision 1143).
struct HandedOverTests {
    private let answer: NSDictionary = [
        NSExtensionJavaScriptPreprocessingResultsKey: [
            "url": "https://example.com/a", "html": "<p>Words</p>",
        ]
    ]
    private let page = Shared.page(url: "https://example.com/a", html: "<p>Words</p>")

    /// As an app hands over an object that is no file or text of its own: packed in an archive.
    private func packed(_ object: NSObject & NSSecureCoding, _ type: UTType) throws -> NSItemProvider {
        handing(try NSKeyedArchiver.archivedData(withRootObject: object, requiringSecureCoding: true), type)
    }
    private func handing(_ data: Data, _ type: UTType) -> NSItemProvider {
        let provider = NSItemProvider()
        provider.registerDataRepresentation(for: type, visibility: .all) { done in
            done(data, nil)
            return nil
        }
        return provider
    }

    @Test func aPageOfSafariComesWithWhatItHolds() async throws {
        #expect(await (try packed(answer, .propertyList)).page() == page)
    }

    @Test func aPageIsReadAsAListAndAsAnArchive() throws {
        let list = try PropertyListSerialization.data(
            fromPropertyList: answer, format: .binary, options: 0)
        #expect(Shared(handedOver: list) == page)
        let archive = try NSKeyedArchiver.archivedData(
            withRootObject: answer, requiringSecureCoding: true)
        #expect(Shared(handedOver: archive) == page)
        #expect(Shared(handedOver: Data("nothing".utf8)) == nil)
    }

    @Test func aLinkIsReadHoweverItIsHandedOver() async throws {
        let url = try #require(URL(string: "https://example.com/b"))
        #expect(await handing(url.dataRepresentation, .url).link() == url.absoluteString)
        #expect(await NSItemProvider(object: url as NSURL).link() == url.absoluteString)
        let mail = try #require(URL(string: "mailto:ada@example.com"))
        #expect(await NSItemProvider(object: mail as NSURL).link() == nil)
    }

    @Test func theLinksInATextAreFound() async throws {
        let text = "Read https://example.com/c today" as NSString
        #expect(await NSItemProvider(object: text).linksInText() == ["https://example.com/c"])
        for text in ["Read https://example.com/c today", "Café: https://example.com/c"] {
            #expect(await (try packed(text as NSString, .plainText)).linksInText() == ["https://example.com/c"])
        }
    }
}
