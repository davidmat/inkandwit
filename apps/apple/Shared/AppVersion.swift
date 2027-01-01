import Foundation

/// Which version of the app this is. Each request to the API says it (decision 1391), so that the API
/// knows which versions are in use and can tell one that is too old.
nonisolated struct AppVersion: Codable, Hashable, Sendable {
    var version: String
    var build: String

    static let this = AppVersion(
        version: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
        build: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String)

    /// The header and its value: `Ink-App: ios 1.0 (12)`.
    static let header = "Ink-App"
    var named: String { "ios \(version) (\(build))" }

    init(version: String?, build: String?) {
        self.version = Self.numbers(version, parts: 3)
        self.build = Self.numbers(build, parts: 1)
    }

    /// The API takes numbers and points alone; anything else would have it refuse what it came with.
    private static func numbers(_ said: String?, parts most: Int) -> String {
        let parts = (said ?? "").split(separator: ".", omittingEmptySubsequences: false)
        let isPlain = parts.allSatisfy { part in
            (1...4).contains(part.count) && part.allSatisfy { $0.isASCII && $0.isNumber }
        }
        return isPlain && (1...most).contains(parts.count) ? parts.joined(separator: ".") : "0"
    }
}
