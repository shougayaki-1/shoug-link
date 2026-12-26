import Foundation

public enum LinkError: Error, LocalizedError, Equatable {
    case unconfigured, signIn, storage, authentication, callback, refused, input, unavailable, uncertain, conflict, limited, invalid, qr, busy

    public var errorDescription: String? {
        switch self {
        case .unconfigured: "接続設定がありません。承認済みの検証版が必要です。"
        case .signIn: "shoug-link 本体で再接続してください。"
        case .storage: "資格情報を保存または取得できません。端末のロックと設定を確認してください。"
        case .authentication: "認証できませんでした。接続設定を確認してください。"
        case .callback: "認証を完了できませんでした。もう一度接続してください。"
        case .refused: "この操作は許可されていません。"
        case .input: "URL、スラッグ、検索条件を確認してください。"
        case .unavailable: "接続できませんでした。しばらく待ってから再度お試しください。"
        case .uncertain: "作成結果を確認できません。最近のリンクを確認してから再試行してください。"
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

    public init(destination: String, slug: String = "") throws {
        let value = destination.trimmed
        let alias = slug.trimmed
        guard Self.webURL(value) != nil, alias.isEmpty || alias.matches("[A-Za-z0-9][A-Za-z0-9_-]{0,63}") else {
            throw LinkError.input
        }
        self.destinationUrl = value
        self.slug = alias.isEmpty ? nil : alias
    }

    public static func webURL(_ value: String, secure: Bool = false) -> URL? {
        guard value.utf8.count <= 4096,
              value.rangeOfCharacter(from: .controlCharacters.union(.whitespacesAndNewlines)) == nil,
              !value.contains("\\"), let url = URL(string: value),
              let scheme = url.scheme?.lowercased(), scheme == "https" || (!secure && scheme == "http"),
              url.host?.isEmpty == false, url.user == nil, url.password == nil,
              url.absoluteString.utf8.count <= 4096 else { return nil }
        return url
    }
}

/// Idempotency is local to this form. A different submission must not discard an uncertain write.
public struct CreationKeys {
    private var pending: [CreateLink: UUID] = [:]
    public init() {}
    public mutating func key(for input: CreateLink) -> UUID {
        if let key = pending[input] { return key }
        let key = UUID()
        pending[input] = key
        return key
    }
    public mutating func complete(_ input: CreateLink) { pending[input] = nil }
}

public struct ShortLink: Identifiable, Sendable, Equatable {
    public let id: String
    public let shortURL: URL
    public let title: String
    public let host: String

    init(_ row: LinkResponse) throws {
        guard row.id.linkID, row.revision > 0, row.status == "active",
              row.slug.matches("[A-Za-z0-9][A-Za-z0-9_-]{0,63}"),
              let short = CreateLink.webURL(row.shortUrl, secure: true), let domain = short.host,
              domain.utf8.count <= 253,
              domain.matches(#"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"#),
              row.shortUrl == "https://" + domain + "/" + row.slug,
              let destination = CreateLink.webURL(row.destinationUrl), let host = destination.host,
              row.title?.utf16.count ?? 0 <= 512 else { throw LinkError.invalid }
        self.id = row.id
        self.shortURL = short
        self.title = row.title ?? ""
        self.host = host
    }
}

struct LinkResponse: Decodable {
    let id: String
    let status: String
    let revision: Int
    let shortUrl: String
    let destinationUrl: String
    let title: String?
    let slug: String
    let createdAt: String
}

struct ListResponse: Decodable {
    let items: [LinkResponse]
    let nextCursor: String?
}

public struct LinkPage: Sendable {
    public let links: [ShortLink]
    public let nextCursor: String?
}
