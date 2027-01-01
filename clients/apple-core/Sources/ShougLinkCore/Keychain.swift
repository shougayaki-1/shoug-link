import Foundation
import Security

public protocol CredentialStore: Sendable {
    func read() throws -> Credentials?
    func save(_ credentials: Credentials) throws
    func clear() throws
}

public enum ClientRole: Sendable { case app, extensionReader }

/// The iOS mirror never contains a refresh credential. macOS has no shared item.
public struct KeychainStore: CredentialStore {
    private let profile: PublicClient
    private let role: ClientRole
    private let account: String
    private let mainGroup: String
    private let sharedGroup: String?
    private let service: String

    public init(profile: PublicClient, role: ClientRole, teamPrefix: String) throws {
        guard teamPrefix.matches(#"[A-Z0-9]{10}\."#), role == .app || profile.application == .iOS else {
            throw LinkError.unconfigured
        }
        self.profile = profile
        self.role = role
        self.account = profile.account
        self.mainGroup = teamPrefix + profile.callbackScheme
        self.sharedGroup = profile.application == .iOS ? mainGroup + ".shared" : nil
        self.service = profile.callbackScheme + ".oauth"
    }

    private func query(_ group: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: group,
            kSecAttrSynchronizable as String: false,
            kSecUseDataProtectionKeychain as String: true,
        ]
    }

    public func read() throws -> Credentials? {
        guard let group = role == .app ? mainGroup : sharedGroup else { throw LinkError.storage }
        var attributes = query(group)
        attributes[kSecReturnData as String] = true
        attributes[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data,
              let result = try? JSONDecoder().decode(Credentials.self, from: data),
              result.valid(for: profile), role == .app || result.refresh == nil else { throw LinkError.storage }
        return result
    }

    private func put(_ value: Credentials, group: String) throws {
        let attributes = query(group)
        let change: [String:Any] = [
            kSecValueData as String: try JSONEncoder().encode(value),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        var status = SecItemUpdate(attributes as CFDictionary, change as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(attributes.merging(change) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw LinkError.storage }
    }

    private func delete(_ group: String) throws {
        let status = SecItemDelete(query(group) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw LinkError.storage }
    }

    public func save(_ credentials: Credentials) throws {
        guard role == .app && credentials.valid(for: profile) else { throw LinkError.storage }
        // Invalidate the old mirror before rotation. If writing fails, a stale extension session cannot survive.
        if let sharedGroup { try delete(sharedGroup) }
        try put(credentials, group: mainGroup)
        if let sharedGroup { try put(credentials.shared, group: sharedGroup) }
    }

    public func clear() throws {
        guard role == .app else { throw LinkError.storage }
        guard let sharedGroup else { return try delete(mainGroup) }
        let shared: Void? = try? delete(sharedGroup)
        try delete(mainGroup)
        if shared == nil { throw LinkError.storage }
    }
}
