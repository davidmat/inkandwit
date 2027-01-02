import Foundation

/// The device the app runs on, in the words of a member, and whether it is an iPad (decision 1570).
/// It is read from the model's name and not from `UIDevice`, which only the main actor may ask: what
/// keeps the library names the device in its failures too.
nonisolated enum ThisDevice {
    static let isPad: Bool = {
        // On a Mac an app for the iPad is laid out as on one.
        if ProcessInfo.processInfo.isiOSAppOnMac { return true }
        return model.hasPrefix("iPad")
    }()

    static let name = isPad ? "iPad" : "iPhone"

    /// "iPad16,6"; a simulator says it beside the Mac's own.
    private static var model: String {
        if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] {
            return simulated
        }
        var system = utsname()
        uname(&system)
        return withUnsafeBytes(of: &system.machine) { bytes in
            String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
        }
    }
}
