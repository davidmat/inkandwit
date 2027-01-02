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

/// The system answers these on a thread of its own, so each takes what it needs there and hands
/// over only values.
extension NSItemProvider {
    fileprivate func page() async -> Shared? {
        await value(.propertyList) { item in
            let results = (item as? NSDictionary)?[NSExtensionJavaScriptPreprocessingResultsKey]
            guard let page = results as? NSDictionary, let url = page["url"] as? String,
                url.lowercased().hasPrefix("http")
            else { return nil }
            return .page(url: url, html: page["html"] as? String)
        }
    }

    fileprivate func link() async -> String? {
        await value(.url) { item in
            let url = item as? URL ?? (item as? Data).flatMap { URL(dataRepresentation: $0, relativeTo: nil) }
            guard let url, let scheme = url.scheme?.lowercased(), scheme.hasPrefix("http") else { return nil }
            return url.absoluteString
        }
    }

    fileprivate func linksInText() async -> [String] {
        let text: String? = await value(.plainText) { item in
            item as? String ?? (item as? Data).map { String(decoding: $0, as: UTF8.self) }
        }
        return text.map { sharedLinks(in: $0) } ?? []
    }

    /// A copy of the file under its own name, in a folder of its own, since the one handed over
    /// goes at once.
    fileprivate func file(_ kind: UploadKind) async -> URL? {
        let name = suggestedName
        return await withCheckedContinuation { done in
            loadFileRepresentation(forTypeIdentifier: kind.type.identifier) { @Sendable file, _ in
                guard let file else { return done.resume(returning: nil) }
                let ending = kind == .pdf ? "pdf" : "epub"
                var kept = file.deletingPathExtension().lastPathComponent
                if let name, !name.isEmpty { kept = name }
                if kept.lowercased().hasSuffix(".\(ending)") { kept.removeLast(ending.count + 1) }
                // A file's name holds 255 bytes, and a letter up to four of them.
                kept = "\(kept.prefix(60)).\(ending)"
                let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
                let copy = folder.appending(path: kept.replacingOccurrences(of: "/", with: "-"))
                do {
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    try FileManager.default.copyItem(at: file, to: copy)
                    done.resume(returning: copy)
                } catch {
                    try? FileManager.default.removeItem(at: folder)
                    done.resume(returning: nil)
                }
            }
        }
    }

    private func value<Value: Sendable>(
        _ type: UTType, _ read: @escaping @Sendable (NSSecureCoding?) -> Value?
    ) async -> Value? {
        await withCheckedContinuation { done in
            loadItem(forTypeIdentifier: type.identifier, options: nil) { @Sendable item, _ in
                done.resume(returning: read(item))
            }
        }
    }
}
