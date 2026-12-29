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
        var id: String { String(format: "01940000-0000-7000-8000-%012d", index) }
        var etag: String { "\"sl-\(id)-v1\"" }
        var receipt: [String: Any] {
            [
                "id": id, "slug": slug, "status": "active", "revision": 1,
                "shortUrl": "https://short.test/\(slug)", "destinationUrl": destination,
                "createdAt": "2026-12-01T00:00:00.000Z",
            ]
        }
        var row: [String: Any] {
            receipt.merging(["title": title, "isFavorite": favorite, "etag": etag]) { _, value in value }
        }
    }

    private var created: [String: (payload: Data, entry: Entry)] = [:]
    private var entries: [Entry] = []
    private var loseFirstWrite = ProcessInfo.processInfo.arguments.contains("--lose-first-write")
    private var failSecondPage = false

    init() {
        if ProcessInfo.processInfo.arguments.contains("--paging") {
            entries = [
                Entry(index: 1, destination: "https://source.test/one", slug: "first1", title: "資料その1"),
                Entry(index: 2, destination: "https://source.test/two", slug: "second", title: "資料その2", favorite: true),
            ]
            failSecondPage = true
        }
    }

    func send(_ request: URLRequest, limit: Int) async throws -> Reply {
        func json(_ object: Any, status: Int = 200, etag: String? = nil) throws -> Reply {
            Reply(status: status, contentType: "application/json",
                  data: try JSONSerialization.data(withJSONObject: object), etag: etag)
        }
        guard let url = request.url else { throw LinkError.invalid }
        if url.path == "/token" {
            return try json(["access_token":"local-only","token_type":"Bearer","expires_in":900])
        }
        if url.path == "/revoke" { return try json([:]) }
        guard url.path == "/api/v1/links", request.value(forHTTPHeaderField: "Authorization") == "Bearer local-only"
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
            if loseFirstWrite {
                loseFirstWrite = false
                throw LinkError.unavailable
            }
            return try json(entry.receipt, status: 201, etag: entry.etag)
        }
        let fields = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let query = fields.first { $0.name == "q" }?.value ?? ""
        let favorites = fields.contains { $0.name == "favorite" && $0.value == "true" }
        let next = fields.contains { $0.name == "cursor" && $0.value == "second" }
        let matches = entries.filter {
            (!favorites || $0.favorite) && (query.isEmpty || $0.slug.contains(query) || $0.title.contains(query))
        }
        if next && failSecondPage {
            failSecondPage = false
            return try json([:], status: 503)
        }
        if !next && matches.count > 1 {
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

    init() {
        let profile = try! PublicClient([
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
                    item.attachments = [NSItemProvider(object: NSURL(string: "https://source.test/shared")!)]
                    return await SharedURL.receive([item])
                },
                           copy: { copied = $0 }, finish: { showingShare = false })
            }
            .environment(\.openURL, OpenURLAction { _ in .discarded })
        }
    }
}
