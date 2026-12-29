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
