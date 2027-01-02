import Foundation
import ShougLinkCore
import SwiftUI

#if !targetEnvironment(simulator)
#error("The offline test host is simulator-only.")
#endif

private final class Memory: CredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: Credentials?
    func read() -> Credentials? { lock.withLock { value } }
    func save(_ credentials: Credentials) { lock.withLock { value = credentials } }
    func clear() { lock.withLock { value = nil } }
}

private actor OfflineAPI: HTTPTransport {
    private struct Entry {
        let index: Int
        let destination: String
        let slug: String
        let title: String
        var favorite = false
        var domain = "short.test"
        var startsAt: String?
        var expiresAt: String?
        var id: String { String(format: "01940000-0000-7000-8000-%012d", index) }
        var etag: String { "\"sl-\(id)-v1\"" }
        var receipt: [String: Any] {
            [
                "id": id, "slug": slug, "status": "active", "revision": 1,
                "shortUrl": "https://\(domain)/\(slug)", "destinationUrl": destination,
                "createdAt": "2026-12-01T00:00:00.000Z",
            ]
        }
        var row: [String: Any] {
            let fields: [String: Any] = ["title": title, "isFavorite": favorite, "etag": etag,
                                         "startsAt": startsAt ?? NSNull(), "expiresAt": expiresAt ?? NSNull()]
            return receipt.merging(fields) { _, value in value }
        }
    }

    private var created: [String: (payload: Data, entry: Entry)] = [:]
    private var entries: [Entry] = []
    private let lostWriteCount: Int
    private var failSecondPage = false
    private var sessionChecks = 0
    private let windows = ProcessInfo.processInfo.arguments.contains("--windows")
    private let addresses = ProcessInfo.processInfo.arguments.contains("--addresses")

    init() {
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("--lose-two-writes") { lostWriteCount = 2 }
        else { lostWriteCount = arguments.contains("--lose-first-write") ? 1 : 0 }
        if ProcessInfo.processInfo.arguments.contains("--paging") {
            entries = [
                Entry(index: 1, destination: "https://source.test/one", slug: "first1", title: "資料その1"),
                Entry(index: 2, destination: "https://source.test/two", slug: "second", title: "資料その2", favorite: true),
            ]
            failSecondPage = true
        } else if addresses {
            entries = [
                Entry(index: 1, destination: "https://short.test/guide", slug: "guide",
                      title: "案内", favorite: true, domain: "other.test"),
                Entry(index: 3, destination: "https://source.test/three", slug: "guide", title: "案内", domain: "third.test"),
                Entry(index: 4, destination: "https://source.test/four", slug: "guides", title: "案内"),
                Entry(index: 2, destination: "https://source.test/two", slug: "guide", title: "案内"),
            ]
            failSecondPage = true
        } else if ProcessInfo.processInfo.arguments.contains("--long-address") {
            let label = String(repeating: "a", count: 63)
            let domain = [label, label, label, String(label.prefix(61))].joined(separator: ".")
            entries = [Entry(index: 1, destination: "https://source.test/one", slug: String(repeating: "b", count: 64),
                             title: "長い短縮URL", domain: domain)]
        } else if windows {
            entries = [
                Entry(index: 1, destination: "https://source.test/one?hidden#also-hidden", slug: "soon",
                      title: String(repeating: "案内", count: 255) + "末尾", startsAt: "2099-01-01T00:00:00.000Z"),
                Entry(index: 2, destination: "https://source.test/two", slug: "ended",
                      title: "終了した案内", expiresAt: "2001-01-01T00:00:00.000Z"),
                Entry(index: 3, destination: "https://source.test/three", slug: "check",
                      title: "時刻不明の案内", expiresAt: "invalid"),
            ]
        }
    }

    func send(_ request: URLRequest, limit: Int) async throws -> Reply {
        func json(_ object: Any, status: Int = 200, etag: String? = nil) throws -> Reply {
            Reply(status: status, contentType: "application/json",
                  data: try JSONSerialization.data(withJSONObject: object), etag: etag)
        }
        guard let url = request.url else { throw LinkError.invalid }
        if url.path == "/oauth/token" {
            return try json(["access_token":"local:grant:token","refresh_token":"local:grant:refresh",
                             "token_type":"Bearer","expires_in":900,"scope":"native:read native:create offline_access"])
        }
        if url.path == "/api/v1/session" {
            guard request.value(forHTTPHeaderField: "Authorization") == "Bearer local:grant:token" else { throw LinkError.refused }
            sessionChecks += 1
            if ProcessInfo.processInfo.arguments.contains("--native-provider-temporary-session") && sessionChecks == 2 {
                return try json([:], status: 503)
            }
            return try json(["ok":!ProcessInfo.processInfo.arguments.contains("--native-provider-reject-session")])
        }
        if url.path == "/token" {
            return try json(["access_token":"local-only","token_type":"Bearer","expires_in":900])
        }
        if url.path == "/revoke" { return try json([:]) }
        guard url.path == "/api/v1/links", ["Bearer local-only", "Bearer local:grant:token"].contains(request.value(forHTTPHeaderField: "Authorization") ?? "")
        else { throw LinkError.refused }
        if request.httpMethod == "POST" {
            guard let key = request.value(forHTTPHeaderField: "Idempotency-Key"), UUID(uuidString: key) != nil,
                  let body = request.httpBody,
                  let values = try JSONSerialization.jsonObject(with: body) as? [String:String],
                  let destination = values["destinationUrl"] else { throw LinkError.invalid }
            if let old = created[key] {
                guard body == old.payload else { return try json([:], status: 409) }
                return try json(old.entry.receipt, status: 201, etag: old.entry.etag)
            }
            let index = entries.count + 1
            let slug = values["slug"] ?? String(format: "demo%02d", index)
            guard !entries.contains(where: { $0.slug == slug }) else { return try json([:], status: 409) }
            let entry = Entry(index: index, destination: destination, slug: slug, title: values["title"] ?? "")
            created[key] = (body, entry)
            entries.insert(entry, at: 0)
            if created.count <= lostWriteCount { throw LinkError.unavailable }
            return try json(entry.receipt, status: 201, etag: entry.etag)
        }
        if ProcessInfo.processInfo.arguments.contains("--boundary") {
            let now = Date.now
            let style = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
            let example = Entry(index: 1, destination: "https://source.test/window", slug: "window",
                                title: "短い公開期間", startsAt: now.addingTimeInterval(5).formatted(style),
                                expiresAt: now.addingTimeInterval(10).formatted(style))
            return try json(["items": [example.row], "nextCursor": NSNull()])
        }
        let fields = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let query = fields.first { $0.name == "q" }?.value?.lowercased() ?? ""
        let favorites = fields.contains { $0.name == "favorite" && $0.value == "true" }
        let cursor = fields.first { $0.name == "cursor" }?.value
        if query == "guide", ProcessInfo.processInfo.arguments.contains("--address-cycle") {
            let index = Int(cursor ?? "0") ?? 0
            let next = index == 4 ? 1 : index + 1
            let row = Entry(index: index + 1, destination: "https://source.test/page", slug: "guide",
                            title: "案内", domain: "\(index).other.test")
            return try json(["items": [row.row], "nextCursor": String(next)])
        }
        let matches = entries.filter {
            (!favorites || $0.favorite) && (query.isEmpty || $0.slug.contains(query) ||
                $0.title.lowercased().contains(query) || $0.destination.lowercased().contains(query))
        }
        let cursors = addresses ? matches.indices.dropFirst().map(String.init) : ["second"]
        if let cursor, !cursors.contains(cursor) { throw LinkError.invalid }
        if cursor != nil && failSecondPage {
            failSecondPage = false
            return try json([:], status: 503)
        }
        if addresses {
            let index = Int(cursor ?? "0") ?? 0
            let next = index + 1 < matches.count ? String(index + 1) : nil
            let page: [String: Any] = ["items": matches.dropFirst(index).prefix(1).map(\.row), "nextCursor": next ?? NSNull()]
            return try json(page)
        }
        if !windows && cursor == nil && matches.count > 1 {
            return try json(["items": [matches[0].row], "nextCursor": "second"])
        }
        // Repeat the previous page's last row to simulate an update during pagination.
        return try json(["items": matches.map(\.row), "nextCursor": NSNull()])
    }
}

@main
struct LocalHost: App {
    private let owner: LinkClient
    private let reader: LinkClient
    @State private var showingShare = false
    @State private var copied: URL?
    @State private var opened: URL?

    init() {
        let native = ProcessInfo.processInfo.arguments.contains("--native-provider") ||
            ProcessInfo.processInfo.arguments.contains("--native-provider-reject-session") ||
            ProcessInfo.processInfo.arguments.contains("--native-provider-temporary-session")
        let profile = try! PublicClient(native ? [
            "authMode":"native-provider","issuerHost":"mcp-dev.link.shoug.org","resourcePath":"/api/v1","clientID":"synthetic",
            "authorizationPath":"/authorize","tokenPath":"/oauth/token","revocationPath":"/oauth/token",
        ] : [
            "issuerHost":"synthetic.cloudflareaccess.com","resourcePath":"/api/v1","clientID":"synthetic",
            "authorizationPath":"/authorize","tokenPath":"/token","revocationPath":"/revoke",
        ])
        let memory = Memory()
        let api = OfflineAPI()
        owner = LinkClient(profile: profile, role: .app, store: memory, transport: api)
        reader = LinkClient(profile: profile, role: .extensionReader, store: memory, transport: api)
    }

    var body: some Scene {
        WindowGroup {
            VStack {
                HStack {
                    Text("合成テスト").font(.caption)
                    Button("共有を試す") { showingShare = true }.accessibilityIdentifier("shareFixture")
                    if let copied { Text(copied.absoluteString).font(.caption).accessibilityIdentifier("clipboard") }
                    if let opened { Text(opened.absoluteString).font(.caption).accessibilityIdentifier("openedWebAddress") }
                }
                HomeView(client: owner, browser: { url in
                    let params = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
                    guard let state = params?.first(where: { $0.name == "state" })?.value else { throw LinkError.callback }
                    return URL(string: PublicClient.redirect + "?state=" + state + "&code=fixture")!
                }, copy: { copied = $0 })
            }
            .sheet(isPresented: $showingShare) {
                SharePanel(client: reader, receive: {
                    let item = NSExtensionItem()
                    let raw = ProcessInfo.processInfo.arguments.contains("--share-url-parts")
                        ? "https://source.test/shared?ref=example#section" : "https://source.test/shared"
                    item.attachments = [NSItemProvider(object: NSURL(string: raw)!)]
                    return await SharedURL.receive([item])
                },
                           copy: { copied = $0 }, finish: { showingShare = false })
            }
            .environment(\.openURL, OpenURLAction { url in opened = url; return .handled })
        }
    }
}
