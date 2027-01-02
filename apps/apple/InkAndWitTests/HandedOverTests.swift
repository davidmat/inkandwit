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

    @Test func aPageOfSafariComesWithWhatItHolds() async {
        let provider = NSItemProvider(item: answer, typeIdentifier: UTType.propertyList.identifier)
        #expect(await provider.page() == page)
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
        let item = NSItemProvider(item: url as NSURL, typeIdentifier: UTType.url.identifier)
        #expect(await item.link() == url.absoluteString)
        #expect(await NSItemProvider(object: url as NSURL).link() == url.absoluteString)
        let mail = try #require(URL(string: "mailto:ada@example.com"))
        #expect(await NSItemProvider(object: mail as NSURL).link() == nil)
    }

    @Test func theLinksInATextAreFound() async {
        let text = "Read https://example.com/c today" as NSString
        #expect(await NSItemProvider(object: text).linksInText() == ["https://example.com/c"])
        let item = NSItemProvider(item: text, typeIdentifier: UTType.plainText.identifier)
        #expect(await item.linksInText() == ["https://example.com/c"])
    }
}
