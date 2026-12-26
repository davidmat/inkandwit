import Foundation

/// Which library the app talks to. The addresses are build settings (`Info.plist`): the Debug build
/// is staging's and the Release build production's, and they stand beside each other on one phone.
nonisolated enum AppEnvironment {
    static let api = url("InkAPI")
    static let web = url("InkWeb")
    /// The scheme the sign-in page's link answers with (`appScheme` in apps/api/src/app-sign-in.ts).
    static let scheme = value("InkScheme")

    /// What the app and its share sheet both reach on the phone (an App Group).
    static let group = value("InkGroup")

    /// Which of Apple's services brings this build its notifications: `sandbox` for one put on a
    /// phone from Xcode, `production` for one from TestFlight or the App Store.
    static var push: String { value("InkPush") }

    private static func value(_ key: String) -> String {
        guard let value = Bundle.main.object(forInfoDictionaryKey: key) as? String, !value.isEmpty
        else { fatalError("Info.plist has no \(key)") }
        return value
    }

    private static func url(_ key: String) -> URL {
        guard let url = URL(string: "https://\(value(key))") else {
            fatalError("Info.plist: \(key) is no host")
        }
        return url
    }
}
