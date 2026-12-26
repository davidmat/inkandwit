import Foundation
import Security

/// The app's own session (decision 1102), kept in the Keychain of this device alone: it is in no
/// backup that another device could restore.
struct SessionStore {
    private let service: String

    init(service: String = "app.inkandwit.session.\(AppEnvironment.scheme)") {
        self.service = service
    }

    /// Where a session waits that was signed out while the API could not be told.
    var left: SessionStore { SessionStore(service: "\(service).left") }

    private var query: [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: "session"]
    }

    func read() -> String? {
        var found: CFTypeRef?
        let asked = query.merging([kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne]) { $1 }
        guard SecItemCopyMatching(asked as CFDictionary, &found) == errSecSuccess,
            let data = found as? Data
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    func write(_ token: String) -> Bool {
        delete()
        let item = query.merging([
            kSecValueData: Data(token.utf8),
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]) { $1 }
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    func delete() {
        SecItemDelete(query as CFDictionary)
    }
}
