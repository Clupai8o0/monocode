import Foundation
import MonoCore
import Security

enum PairingStore {
    private static let key = "pairing"
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.clupai.monocode.next.pairing"
    ]

    static var hasPairing: Bool {
        UserDefaults.standard.dictionary(forKey: key) != nil
    }

    static func load() throws -> Pairing?
    {
        guard let stored = UserDefaults.standard.dictionary(forKey: key),
              let baseURL = stored["url"] as? String, let name = stored["name"] as? String else {
            return nil
        }
        // Bind the credential to the saved host even if a write was interrupted.
        var lookup = query
        lookup[kSecAttrAccount as String] = baseURL
        lookup[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data,
              let token = String(data: data, encoding: .utf8) else {
            throw StoreError.unavailable
        }
        return Pairing(baseUrl: baseURL, token: token, name: name)
    }

    static func save(_ pairing: Pairing) throws
    {
        let values: [String: Any] = [
            kSecAttrAccount as String: pairing.baseUrl,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            kSecValueData as String: Data(pairing.token.utf8)
        ]
        var status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            let item = query.merging(values) { _, new in new }
            status = SecItemAdd(item as CFDictionary, nil)
        }
        guard status == errSecSuccess else {
            throw StoreError.unavailable
        }
        UserDefaults.standard.set(["url": pairing.baseUrl, "name": pairing.name], forKey: key)
    }

    enum StoreError: Error {
        case unavailable
    }
}
