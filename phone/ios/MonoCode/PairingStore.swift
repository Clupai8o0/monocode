import Foundation
import MonoCore
import Security

nonisolated final class PairingStore: PhoneStore {
    private enum StoreError: Error {
        case unavailable
    }

    private let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.clupai.monocode.next.pairing"
    ]
    private let account = "pairing"
    private var saved: [String: String]

    init() throws
    {
        // Read one snapshot. A temporarily locked Keychain must not look like an unpaired phone.
        var lookup = query
        lookup[kSecAttrAccount as String] = account
        lookup[kSecReturnData as String] = true
        var result: CFTypeRef?
        switch SecItemCopyMatching(lookup as CFDictionary, &result) {
        case errSecItemNotFound:
            saved = [:]
        case errSecSuccess:
            guard let data = result as? Data,
                  let values = try? JSONDecoder().decode([String: String].self, from: data) else {
                throw StoreError.unavailable
            }
            saved = values
        default:
            throw StoreError.unavailable
        }
    }

    func get(key: String) -> String?
    {
        saved[key]
    }

    func put(values: [String: Any]) throws
    {
        var next = saved
        // Kotlin's nullable map entries cross NSDictionary as NSNull.
        for (key, value) in values {
            if value is NSNull {
                next.removeValue(forKey: key)
            } else if let string = value as? String {
                next[key] = string
            } else {
                throw StoreError.unavailable
            }
        }
        let attributes: [String: Any] = [
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            kSecValueData as String: try JSONEncoder().encode(next)
        ]
        // The spike used the URL as the account. Replace its item in place on the first pairing.
        var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            let item = query.merging(attributes) { _, new in new }
            status = SecItemAdd(item as CFDictionary, nil)
        }
        guard status == errSecSuccess else {
            throw StoreError.unavailable
        }
        saved = next
    }

    func clear() throws
    {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw StoreError.unavailable
        }
        saved.removeAll()
    }
}
