import Foundation
import Network

public enum LinkError: Error, LocalizedError, Equatable {
    case unconfigured, signIn, storage, authentication, callback, refused, input, unavailable, uncertain, conflict, limited, invalid, qr, busy
    case retryExpired, repeatedCursor, serverAuthentication, browserCallback, callbackRejected

    public var errorDescription: String? {
        switch self {
        case .unconfigured: "接続設定がありません。承認済みの検証版が必要です。"
        case .signIn: "shoug-link 本体で再接続してください。"
        case .serverAuthentication: "サーバーで接続が確認できません。本体の接続状態を確認してください。"
        case .storage: "資格情報を保存または取得できません。端末のロックと設定を確認してください。"
        case .authentication: "認証できませんでした。接続設定を確認してください。"
        case .callback: "認証を完了できませんでした。もう一度接続してください。"
        case .browserCallback: "認証ブラウザからアプリへ戻れませんでした。"
        case .callbackRejected: "認証の戻り先を確認できませんでした。"
        case .refused: "この操作は許可されていません。"
        case .input: "URL、名前、スラッグ、検索条件を確認してください。"
        case .unavailable: "接続できませんでした。しばらく待ってから再度お試しください。"
        case .uncertain: "作成結果を確認できません。最近のリンクを確認してから再試行してください。"
        case .retryExpired: "最初の送信から23時間が過ぎたため、再送できません。一覧で作成結果を確認してください。"
        case .repeatedCursor: "同じページが繰り返されたため、検索を中止しました。"
        case .conflict: "スラッグまたは作成内容が競合しています。"
        case .limited: "利用回数の上限です。しばらく待ってから再度お試しください。"
        case .invalid: "応答を確認できませんでした。"
        case .qr: "QRコードを作成できませんでした。"
        case .busy: "処理が終わるまでお待ちください。"
        }
    }

    public static func message(_ error: Error) -> String {
        ((error as? LinkError) ?? .unavailable).localizedDescription
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    func matches(_ pattern: String) -> Bool {
        range(of: pattern, options: .regularExpression).map { $0 == startIndex..<endIndex } ?? false
    }
    var linkID: Bool {
        matches("[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")
    }
}

public struct CreateLink: Hashable, Encodable, Sendable {
    public let destinationUrl: String
    public let slug: String?
    public let title: String?

    public init(destination: String, slug: String = "", title: String = "") throws {
        let value = destination.trimmed
        let alias = slug.trimmed
        let name = title.trimmed
        guard Self.webURL(value) != nil, alias.isEmpty || alias.matches("[A-Za-z0-9][A-Za-z0-9_-]{0,63}"),
              name.utf16.count <= 512, name.rangeOfCharacter(from: .newlines) == nil else {
            throw LinkError.input
        }
        self.destinationUrl = value
        self.slug = alias.isEmpty ? nil : alias.lowercased()
        self.title = name.isEmpty ? nil : name
    }

    // Swift's canonical Unicode equivalence can hide distinct URL paths or titles.
    // The server binds each idempotency key to the specific request.
    public static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.slug == rhs.slug && lhs.destinationUrl.utf8.elementsEqual(rhs.destinationUrl.utf8)
            && (lhs.title ?? "").utf8.elementsEqual((rhs.title ?? "").utf8)
    }

    public static func webURL(_ value: String, secure: Bool = false) -> URL? {
        webAddress(value, secure: secure)?.url
    }

    private static func webAddress(_ value: String, secure: Bool = false) -> (url: URL, scheme: String, host: String)? {
        guard value.utf8.count <= 4096,
              value.rangeOfCharacter(from: .controlCharacters.union(.whitespacesAndNewlines)) == nil,
              !value.contains("\\"), let url = URL(string: value),
              let scheme = url.scheme?.lowercased(), scheme == "https" || (!secure && scheme == "http"),
              url.host?.isEmpty == false, url.user == nil, url.password == nil,
              url.absoluteString.utf8.count <= 4096 else { return nil }
        var authority = URLComponents()
        authority.host = URLComponents(url: url, resolvingAgainstBaseURL: false)?.host
        guard let host = authority.encodedHost?.lowercased(), !host.isEmpty, !host.contains("%") else { return nil }
        if host.hasPrefix("[") {
            let literal = host.dropFirst().dropLast()
            guard host.hasSuffix("]"), let address = IPv6Address(String(literal)) else { return nil }
            if let tail = literal.split(separator: ":").last, tail.contains("."), !decimalIPv4(tail) { return nil }
            return (url, scheme, serializedIPv6(address))
        }
        // A numeric final label triggers the Web URL parser's legacy IPv4 rules.
        // Only accept four decimal octets, never octal, hex or shortened addresses.
        if let last = host.split(separator: ".").last, String(last).matches("^(?:[0-9]+|0x[0-9a-f]*)$") {
            let literal = host.dropLast(host.hasSuffix(".") ? 1 : 0)
            guard decimalIPv4(literal) else { return nil }
            return (url, scheme, String(literal))
        }
        return (url, scheme, host)
    }

    private static func decimalIPv4(_ literal: Substring) -> Bool {
        let octets = literal.split(separator: ".", omittingEmptySubsequences: false)
        return octets.count == 4 && octets.allSatisfy {
            guard let number = UInt8($0) else { return false }
            return String(number) == $0
        }
    }

    // WHATWG IPv6 serializer. Use the parsed bytes even for IPv4-mapped addresses:
    // the platform's display string can use a dotted suffix instead of hex.
    private static func serializedIPv6(_ address: IPv6Address) -> String {
        let bytes = address.rawValue
        let words = stride(from: 0, to: 16, by: 2).map {
            String(Int(bytes[$0]) << 8 | Int(bytes[$0 + 1]), radix: 16)
        }
        var longest = 0..<0
        var start = 0
        for end in 0...words.count where end == words.count || words[end] != "0" {
            if end - start > max(1, longest.count) { longest = start..<end }
            start = end + 1
        }
        if longest.isEmpty { return "[" + words.joined(separator: ":") + "]" }
        let left = words[..<longest.lowerBound].joined(separator: ":")
        let right = words[longest.upperBound...].joined(separator: ":")
        return "[\(left)::\(right)]"
    }

    /// Compare against the API's serialized HTTP(S) URL. Foundation handles the authority
    /// but auto-escapes raw brackets, percent signs and fragment hashes.
    /// Keep these distinct from pre-escaped input in both receipts and retry identities.
    var expectedDestination: String? {
        guard let (url, scheme, host) = Self.webAddress(destinationUrl) else { return nil }
        var origin = scheme + "://" + host
        if let port = url.port, port != (scheme == "https" ? 443 : 80) { origin += ":\(port)" }

        let suffix = destinationUrl.utf8.dropFirst(scheme.utf8.count + 3)
            .drop { $0 != UInt8(ascii: "/") && $0 != UInt8(ascii: "?") && $0 != UInt8(ascii: "#") }
        let resource = suffix.prefix { $0 != UInt8(ascii: "#") }
        let rawPath = resource.prefix { $0 != UInt8(ascii: "?") }
        // WHATWG URL Standard §1.3. Separators are already split, and the input excludes spaces.
        func encoded(_ bytes: String.UTF8View.SubSequence, excluding extra: String) -> String? {
            let allowed = CharacterSet(charactersIn: "!"..."~").subtracting(CharacterSet(charactersIn: "\"<>" + extra))
            return String(decoding: bytes, as: UTF8.self).addingPercentEncoding(withAllowedCharacters: allowed)
        }
        guard let path = encoded(rawPath, excluding: "^`{}"),
              let query = encoded(resource.dropFirst(rawPath.count), excluding: "'"),
              let fragment = encoded(suffix.dropFirst(resource.count), excluding: "`") else { return nil }
        // The URL parser treats escaped and literal dot segments alike, and keeps
        // empty segments. Never unescape other bytes (in particular an encoded slash).
        let segments = path.split(separator: "/", omittingEmptySubsequences: false).dropFirst()
        var normalized: [Substring] = []
        for index in segments.indices {
            let segment = segments[index]
            let dot = segment.removingPercentEncoding
            if dot == "." || dot == ".." {
                if dot == ".." { _ = normalized.popLast() }
                if index == segments.index(before: segments.endIndex) { normalized.append("") }
            } else {
                normalized.append(segment)
            }
        }
        return origin + "/" + normalized.joined(separator: "/") + query + fragment
    }

    func matchesDestination(_ returned: String) -> Bool {
        guard let expectedDestination else { return false }
        return expectedDestination.utf8.elementsEqual(returned.utf8)
    }
}

public struct ShortLink: Identifiable, Sendable, Hashable {
    public let id: String
    public let shortURL: URL
    public let title: String
    public let host: String
    /// The list includes publication settings. A creation or single-link receipt does not.
    public let period: PublicationPeriod?

    /// The public redirect treats the one ASCII slug and host as case insensitive.
    public static func address(in query: String) -> URL? {
        let input = query.trimmed
        guard input.utf8.count <= 8 + 253 + 1 + 64, input.utf8.allSatisfy({ $0 < 128 }) else { return nil }
        let value = input.lowercased()
        guard value.hasPrefix("https://"),
              let short = CreateLink.webURL(value, secure: true), let domain = short.host,
              domain.utf8.count <= 253,
              domain.matches(#"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?"#),
              short.lastPathComponent.matches("[a-z0-9][a-z0-9_-]{0,63}"),
              value == "https://" + domain + "/" + short.lastPathComponent else { return nil }
        return short
    }

    init(_ row: LinkResponse, period: PublicationPeriod? = nil) throws {
        guard row.id.linkID, row.revision > 0, row.status == "active",
              let short = Self.address(in: row.shortUrl), short.absoluteString == row.shortUrl,
              short.lastPathComponent == row.slug,
              let destination = CreateLink.webURL(row.destinationUrl), let host = destination.host,
              row.title?.utf16.count ?? 0 <= 512 else { throw LinkError.invalid }
        self.id = row.id
        self.shortURL = short
        self.title = row.title ?? ""
        self.host = host
        self.period = period
    }
}

struct LinkResponse: Decodable {
    struct UsageLimit: Decodable {
        let maxCount: Int
        let requiresConfirmation: Bool
    }

    let id: String
    let status: String
    let revision: Int
    let shortUrl: String
    let destinationUrl: String
    let title: String?
    let slug: String
    let createdAt: String
    let etag: String?
    let isFavorite: Bool?
    let folderId: String?
    let tagIds: [String]?
    let passwordProtected: Bool?
    let usageLimit: UsageLimit?

    var expectedETag: String { "\"sl-\(id)-v\(revision)\"" }
}

struct ListResponse: Decodable {
    struct Item: Decodable {
        let link: ShortLink
        let isFavorite: Bool?

        init(from decoder: Decoder) throws {
            let row = try LinkResponse(from: decoder)
            guard row.etag == row.expectedETag else { throw LinkError.invalid }
            isFavorite = row.isFavorite
            let period = (try? PublicationPeriod(from: decoder)) ?? .unknown
            link = try ShortLink(row, period: period)
        }
    }

    let items: [Item]
    let nextCursor: String?
}

public struct LinkPage: Sendable {
    public let links: [ShortLink]
    public let nextCursor: String?
}
