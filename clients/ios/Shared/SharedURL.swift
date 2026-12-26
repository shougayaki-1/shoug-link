import Foundation
import ShougLinkCore
import UniformTypeIdentifiers

@MainActor
enum SharedURL {
    static func receive(_ items: [NSExtensionItem]) async -> URL? {
        let providers = items.flatMap { $0.attachments ?? [] }
            .filter { $0.hasItemConformingToTypeIdentifier(UTType.url.identifier) && $0.canLoadObject(ofClass: NSURL.self) }
        guard providers.count == 1, let provider = providers.first else { return nil }
        let value: URL? = await withCheckedContinuation { continuation in
            provider.loadObject(ofClass: NSURL.self) { value, error in
                continuation.resume(returning: error == nil ? value as? URL : nil)
            }
        }
        guard let value else { return nil }
        return CreateLink.webURL(value.absoluteString)
    }
}
