import DecoraitCore
import Foundation
import Security

/// The sign-in, in the Keychain: on this device only, and not in backups.
final class KeychainStore: SecureStore {
    private let service = "app.decorait"

    init() {
        // The Keychain outlives the app. Installed again, start signed out.
        let installed = "installed"
        if !UserDefaults.standard.bool(forKey: installed) {
            SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
            UserDefaults.standard.set(true, forKey: installed)
        }
    }

    private func query(_ key: String) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: key]
    }

    func read(key: String) -> String? {
        var query = query(key)
        query[kSecReturnData] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func write(key: String, value: String?) {
        guard let value else {
            SecItemDelete(query(key) as CFDictionary)
            return
        }
        let data: [CFString: Any] = [
            kSecValueData: Data(value.utf8),
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        if SecItemUpdate(query(key) as CFDictionary, data as CFDictionary) == errSecItemNotFound {
            SecItemAdd(query(key).merging(data) { $1 } as CFDictionary, nil)
        }
    }
}
