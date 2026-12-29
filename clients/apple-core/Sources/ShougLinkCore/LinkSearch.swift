import Foundation

/// A continuation belongs to one set of filters. Keep every cursor, including
/// those crossed automatically inside an exact URL search, until the filters change.
public struct LinkSearch: Sendable {
    private let target: URL?
    private let term: String
    private let favorites: Bool
    private var seen = Set<String>()
    private(set) var cursor: String?

    public static func acceptsText(_ query: String) -> Bool {
        let text = query.trimmed
        return text.utf16.count <= 256 && text.rangeOfCharacter(from: .controlCharacters) == nil
    }

    public init(query: String, favorites: Bool = false, matchShortURL: Bool) {
        target = matchShortURL ? ShortLink.address(in: query) : nil
        term = target?.lastPathComponent ?? query
        self.favorites = favorites
    }

    public enum ShortcutFailure: Error, LocalizedError, CustomLocalizedStringResourceConvertible, Equatable {
        case invalidAddress, moreCandidates

        public var localizedStringResource: LocalizedStringResource {
            switch self {
            case .invalidAddress:
                "主URLの完全一致には、ドメインとスラッグだけのHTTPSの短縮URLを入力してください。"
            case .moreCandidates:
                "候補がまだあります。Shoug Link本体の「検索」で同じ主URLと絞り込みを指定し、「続きを検索」を押してください。"
            }
        }

        public var errorDescription: String? { String(localized: localizedStringResource) }
    }

    /// A shortcut has no interactive continuation. Never substitute a text
    /// result for an explicit URL lookup, or report a partial scan as no match.
    public static func shortcutResults(query: String?, favorites: Bool = false, matchShortURL: Bool = false,
                                       using client: LinkClient) async throws -> [ShortLink] {
        let text = query ?? ""
        let search = Self(query: text, favorites: favorites, matchShortURL: matchShortURL)
        if matchShortURL && (text != text.trimmed || search.target == nil) { throw ShortcutFailure.invalidAddress }
        let page = try await search.load(using: client)
        if matchShortURL && page.next != nil { throw ShortcutFailure.moreCandidates }
        return page.links
    }

    public func load(using client: LinkClient) async throws -> (links: [ShortLink], next: LinkSearch?) {
        // Only advance on success. A failed request can safely retry this same continuation.
        var more = self
        for _ in 0..<3 {
            try Task.checkCancellation()
            let page = try await client.list(query: term, cursor: more.cursor, favorites: favorites)
            if let next = page.nextCursor, !more.seen.insert(next).inserted { throw LinkError.repeatedCursor }
            more.cursor = page.nextCursor
            guard let target else { return (page.links, more.cursor == nil ? nil : more) }
            // The API matches slug substrings and private text, not the public hostname.
            let matches = page.links.filter { $0.shortURL.absoluteString == target.absoluteString }
            guard matches.count <= 1 else { throw LinkError.invalid }
            if !matches.isEmpty || more.cursor == nil { return (matches, nil) }
        }
        return ([], more)
    }
}
