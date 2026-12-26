import Foundation
import ShougLinkCore
import UIKit
import UniformTypeIdentifiers

enum ClientConfiguration {
    static func load(role: ClientRole, bundle: Bundle = .main) -> LinkClient? {
        guard let metadata = bundle.object(forInfoDictionaryKey: "PublicOAuth") as? [String:String],
              let prefix = bundle.object(forInfoDictionaryKey: "KeychainPrefix") as? String,
              let profile = try? PublicClient(metadata),
              let store = try? KeychainStore(profile: profile, role: role, teamPrefix: prefix) else { return nil }
        return LinkClient(profile: profile, role: role, store: store)
    }

    @MainActor static func copy(_ url: URL) {
        UIPasteboard.general.setItems([[UTType.plainText.identifier:url.absoluteString]],
                                    options: [.localOnly:true, .expirationDate:Date().addingTimeInterval(600)])
    }
}
