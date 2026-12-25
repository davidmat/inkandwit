import AVFoundation
import Foundation
import UniformTypeIdentifiers

/// Gives the system's player a recording or a video the library keeps, piece by piece as it asks:
/// the player itself has no way to say whose session it is.
nonisolated final class OwnFile: NSObject, AVAssetResourceLoaderDelegate, @unchecked Sendable {
    private static let piece = 1024 * 1024
    private let request: URLRequest
    private let session: URLSession
    private let queue = DispatchQueue(label: "app.inkandwit.own-file")
    /// Read and written on `queue`, where the player calls.
    private var running: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(_ request: URLRequest) {
        self.request = request
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = 30
        session = URLSession(configuration: configuration)
    }

    deinit { session.invalidateAndCancel() }

    /// The player holds no delegate, so this is held for as long as it plays.
    func asset() -> AVURLAsset {
        let asset = AVURLAsset(url: URL(string: "ink-file://library/file")!)
        asset.resourceLoader.setDelegate(self, queue: queue)
        return asset
    }

    func resourceLoader(
        _ loader: AVAssetResourceLoader,
        shouldWaitForLoadingOfRequestedResource asked: AVAssetResourceLoadingRequest
    ) -> Bool {
        let asked = Asked(request: asked)
        running[ObjectIdentifier(asked.request)] = Task { await self.answer(asked) }
        return true
    }

    func resourceLoader(
        _ loader: AVAssetResourceLoader, didCancel asked: AVAssetResourceLoadingRequest
    ) {
        running.removeValue(forKey: ObjectIdentifier(asked))?.cancel()
    }

    /// A question of the player's, which one task answers.
    private struct Asked: @unchecked Sendable { let request: AVAssetResourceLoadingRequest }

    private func answer(_ asked: Asked) async {
        let request = asked.request
        do {
            if let about = request.contentInformationRequest {
                let (_, type, length) = try await read(0..<2)
                about.contentType = type.flatMap { UTType(mimeType: $0) }?.identifier
                about.contentLength = Int64(length)
                about.isByteRangeAccessSupported = true
            }
            if let wanted = request.dataRequest {
                var at = Int(wanted.requestedOffset)
                var end = wanted.requestsAllDataToEndOfResource ? Int.max : at + wanted.requestedLength
                while at < end {
                    try Task.checkCancellation()
                    let (data, _, length) = try await read(at..<min(end, at + Self.piece))
                    guard !data.isEmpty else { break }
                    wanted.respond(with: data)
                    at += data.count
                    end = min(end, length)
                }
            }
            if !Task.isCancelled { request.finishLoading() }
        } catch {
            if !Task.isCancelled { request.finishLoading(with: error) }
        }
    }

    private func read(_ part: Range<Int>) async throws -> (Data, type: String?, length: Int) {
        var request = request
        request.setValue(
            "bytes=\(part.lowerBound)-\(part.upperBound - 1)", forHTTPHeaderField: "Range")
        let (data, response) = try await session.data(for: request)
        guard let response = response as? HTTPURLResponse, response.statusCode == 206,
            let length = Self.length(response.value(forHTTPHeaderField: "Content-Range"))
        else { throw URLError(.badServerResponse) }
        return (data, response.mimeType, length)
    }

    /// How long the whole file is, from `bytes 0-1/500`.
    static func length(_ range: String?) -> Int? {
        range?.split(separator: "/").last.flatMap { Int($0) }
    }
}
