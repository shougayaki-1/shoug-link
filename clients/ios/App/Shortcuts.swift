import AppIntents
import ShougLinkCore
import UniformTypeIdentifiers

/// Keep destinations and private notes out of system entities.
struct SavedLink: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "短縮リンク"
    static let defaultQuery = LinkQuery()
    let id: String
    let shortURL: URL
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(shortURL.absoluteString)") }

    init(_ link: ShortLink) {
        id = link.id
        shortURL = link.shortURL
    }

    func resolve() async throws -> ShortLink { try await AppServices.connected().get(id: id) }
}

struct LinkQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [SavedLink] {
        guard identifiers.count <= 20 else { throw LinkError.input }
        let client = try AppServices.connected()
        var results: [SavedLink] = []
        for id in identifiers {
            results.append(SavedLink(try await client.get(id: id)))
        }
        return results
    }

    func entities(matching string: String) async throws -> [SavedLink] {
        try await AppServices.connected().list(query: string).links.map(SavedLink.init)
    }

    func suggestedEntities() async throws -> [SavedLink] { [] }
}

enum ShortcutDestinationParts: String, AppEnum {
    case keep, withoutQuery, withoutFragment, withoutBoth
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "転送先URLの調整"
    static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [
        .keep: "そのまま", .withoutQuery: "パラメータ（?）を外す",
        .withoutFragment: "ページ内の位置（#）を外す", .withoutBoth: "両方を外す"
    ]
    var edit: DestinationEdit? {
        switch self {
        case .keep: nil
        case .withoutQuery: .removeQuery
        case .withoutFragment: .removeFragment
        case .withoutBoth: .removeBoth
        }
    }
}

struct CreateShortLink: AppIntent {
    static let title: LocalizedStringResource = "短縮URLを作成"
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    @Parameter(title: "転送先URL") var destination: URL
    @Parameter(title: "スラッグ") var slug: String?
    @Parameter(title: "名前") var linkName: String?
    @Parameter(title: "転送先URLの調整", default: .keep) var destinationParts: ShortcutDestinationParts

    func perform() async throws -> some IntentResult & ReturnsValue<SavedLink> {
        let input = try CreationInputIssue.validated(destination: destination.absoluteString,
                                                    slug: slug ?? "", title: linkName ?? "")
            .editingDestination(destinationParts.edit)
        let client = try AppServices.connected()
        var summary = input.destinationUrl
        if let title = input.title { summary += "\n名前：\(title)" }
        if let slug = input.slug { summary += "\nスラッグ：\(slug)" }
        try await requestConfirmation(actionName: .create, dialog: "このURLを短縮しますか？ \(summary)")
        return .result(value: SavedLink(try await client.create(input, key: UUID())))
    }
}

struct FindLinks: AppIntent {
    static let title: LocalizedStringResource = "短縮リンクを検索"
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    @Parameter(title: "検索語") var search: String?
    @Parameter(title: "お気に入りのみ", default: false) var favorites: Bool
    @Parameter(title: "主URLの完全一致", default: false) var matchShortURL: Bool

    func perform() async throws -> some IntentResult & ReturnsValue<[SavedLink]> {
        let links = try await LinkSearch.shortcutResults(query: search, favorites: favorites,
                                                         matchShortURL: matchShortURL, using: AppServices.connected())
        return .result(value: links.map(SavedLink.init))
    }
}

struct GetShortLink: AppIntent {
    static let title: LocalizedStringResource = "短縮URLを取得"
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    @Parameter(title: "短縮リンク") var link: SavedLink
    func perform() async throws -> some IntentResult & ReturnsValue<URL> {
        .result(value: try await link.resolve().shortURL)
    }
}

struct CopyShortLink: AppIntent {
    static let title: LocalizedStringResource = "短縮URLをコピー"
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    @Parameter(title: "短縮リンク") var link: SavedLink
    @MainActor func perform() async throws -> some IntentResult {
        ClientConfiguration.copy(try await link.resolve().shortURL)
        return .result()
    }
}

struct GenerateQR: AppIntent {
    static let title: LocalizedStringResource = "短縮リンクのQRコードを作成"
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    @Parameter(title: "短縮リンク") var link: SavedLink
    func perform() async throws -> some IntentResult & ReturnsValue<IntentFile> {
        let data = try QRCode.png(for: await link.resolve())
        return .result(value: IntentFile(data: data, filename: "short-link.png", type: .png))
    }
}

struct OpenLinkManager: AppIntent {
    static let title: LocalizedStringResource = "リンク管理を開く"
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    static let openAppWhenRun = true
    func perform() async throws -> some IntentResult { .result() }
}

struct LinkShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: CreateShortLink(), phrases: ["\(.applicationName)でURLを短縮"],
                    shortTitle: "短縮URLを作成", systemImageName: "link")
        AppShortcut(intent: FindLinks(), phrases: ["\(.applicationName)でリンクを検索"],
                    shortTitle: "リンクを検索", systemImageName: "magnifyingglass")
        AppShortcut(intent: OpenLinkManager(), phrases: ["\(.applicationName)を開く"],
                    shortTitle: "リンク管理を開く", systemImageName: "link.circle")
    }
}
