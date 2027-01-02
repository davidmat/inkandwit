import SwiftUI
import UniformTypeIdentifiers

/// The share sheet's way in: reads what another app shares and saves it. Its page (`ShareScreen`)
/// goes away by itself when that worked. The system starts it by this name (Config/Share-Info.plist).
@objc(ShareController)
final class ShareController: UIViewController {
    private let model = ShareModel()

    override func viewDidLoad() {
        super.viewDidLoad()
        // What fails here is kept, and told by the app.
        Faults.shared.start(Faults.settings)
        let screen = UIHostingController(
            rootView: ShareScreen(model: model) { [weak self] in self?.close() })
        addChild(screen)
        screen.view.frame = view.bounds
        screen.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(screen.view)
        screen.didMove(toParent: self)
        Task {
            let shared = await read()
            await model.save(shared)
            for case .file(let copy, _) in shared {
                try? FileManager.default.removeItem(at: copy.deletingLastPathComponent())
            }
        }
    }

    private func close() {
        extensionContext?.completeRequest(returningItems: nil)
    }

    // MARK: What was shared

    private func read() async -> [Shared] {
        let items = (extensionContext?.inputItems ?? []).compactMap { $0 as? NSExtensionItem }
        let things = items.flatMap { $0.attachments ?? [] }
        func all(_ type: UTType) -> [NSItemProvider] {
            things.filter { $0.hasItemConformingToTypeIdentifier(type.identifier) }
        }
        // Safari's answer from share/page.ts comes first: it holds the page.
        if let page = all(.propertyList).first, let shared = await page.page() { return [shared] }
        var files: [Shared] = []
        for thing in things {
            for kind in UploadKind.documents
            where thing.hasItemConformingToTypeIdentifier(kind.type.identifier) {
                files.append(await thing.file(kind).map { .file($0, kind) } ?? .nothing)
                break
            }
        }
        let others = all(.fileURL).count { thing in
            !UploadKind.documents.contains { thing.hasItemConformingToTypeIdentifier($0.type.identifier) }
        }
        if !files.isEmpty { return files + Array(repeating: .otherFile, count: others) }
        var links: [String] = []
        for thing in all(.url) {
            if let url = await thing.link(), !links.contains(url) { links.append(url) }
        }
        if links.isEmpty {
            for thing in all(.plainText) where links.isEmpty { links = await thing.linksInText() }
        }
        if !links.isEmpty { return links.map { .page(url: $0, html: nil) } }
        return [others == 0 ? .nothing : .otherFile]
    }
}
