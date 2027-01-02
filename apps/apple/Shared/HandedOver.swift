import UIKit
import UniformTypeIdentifiers

/// The system answers these on a thread of its own, so each takes what it needs there and hands
/// over only values.
extension NSItemProvider {
    /// A page Safari read with share/page.ts: its address and what it holds.
    func page() async -> Shared? { await data(.propertyList).flatMap(Shared.init(handedOver:)) }

    func link() async -> String? {
        var url = await object(URL.self)
        if url == nil { url = await data(.url).flatMap { URL(dataRepresentation: $0, relativeTo: nil) } }
        guard let url, let scheme = url.scheme?.lowercased(), scheme.hasPrefix("http") else { return nil }
        return url.absoluteString
    }

    func linksInText() async -> [String] {
        var text = await object(String.self)
        if text == nil, let data = await data(.plainText) {
            // Packed as an object of its own, in which only plain English can be read as it is.
            let packed = try? NSKeyedUnarchiver.unarchivedObject(ofClass: NSString.self, from: data)
            text = packed as String? ?? String(decoding: data, as: UTF8.self)
        }
        return text.map { sharedLinks(in: $0) } ?? []
    }

    /// A copy of the file under its own name, in a folder of its own, since the one handed over
    /// goes at once.
    func file(_ kind: UploadKind) async -> URL? {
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

    private func object<Value: _ObjectiveCBridgeable & Sendable>(_ type: Value.Type) async -> Value?
    where Value._ObjectiveCType: NSItemProviderReading {
        guard canLoadObject(ofClass: type) else { return nil }
        return await withCheckedContinuation { done in
            _ = loadObject(ofClass: type) { @Sendable value, _ in done.resume(returning: value) }
        }
    }

    private func data(_ type: UTType) async -> Data? {
        await withCheckedContinuation { done in
            _ = loadDataRepresentation(for: type) { @Sendable data, _ in done.resume(returning: data) }
        }
    }
}

extension Shared {
    /// The answer of share/page.ts as the system hands it over: a property list, or an archive of one.
    nonisolated init?(handedOver data: Data) {
        let list =
            (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? NSDictionary
        let key = NSExtensionJavaScriptPreprocessingResultsKey
        let kinds: [AnyClass] = [
            NSDictionary.self, NSArray.self, NSString.self, NSNumber.self, NSNull.self,
        ]
        let archived =
            (try? NSKeyedUnarchiver.unarchivedObject(ofClasses: kinds, from: data)) as? NSDictionary
        guard let page = (list?[key] ?? archived?[key]) as? NSDictionary, let url = page["url"] as? String,
            url.lowercased().hasPrefix("http")
        else { return nil }
        self = .page(url: url, html: page["html"] as? String)
    }
}
