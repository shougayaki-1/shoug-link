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
    private var created: [String:String] = [:]

    func send(_ request: URLRequest, limit: Int) async throws -> Reply {
        func json(_ object: Any, status: Int = 200) throws -> Reply {
            Reply(status: status, contentType: "application/json",
                  data: try JSONSerialization.data(withJSONObject: object),
                  etag: #""sl-01940000-0000-7000-8000-000000000001-v1""#)
        }
        guard let url = request.url else { throw LinkError.invalid }
        if url.path == "/token" {
            return try json(["access_token":"local-only","token_type":"Bearer","expires_in":900])
        }
        if url.path == "/revoke" { return try json([:]) }
        guard url.path == "/api/v1/links", request.value(forHTTPHeaderField: "Authorization") == "Bearer local-only"
        else { throw LinkError.refused }
        func row(_ destination: String) -> [String:Any] {
            [
                "id":"01940000-0000-7000-8000-000000000001", "slug":"demo", "status":"active",
                "revision":1, "shortUrl":"https://short.test/demo", "destinationUrl":destination,
                "createdAt":"2026-12-01T00:00:00.000Z", "title":"検証記事",
            ]
        }
        if request.httpMethod == "POST" {
            guard let key = request.value(forHTTPHeaderField: "Idempotency-Key"), UUID(uuidString: key) != nil,
                  let body = request.httpBody,
                  let values = try JSONSerialization.jsonObject(with: body) as? [String:String],
                  let destination = values["destinationUrl"] else { throw LinkError.invalid }
            created[key] = destination
            return try json(row(destination), status: 201)
        }
        let fields = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let query = fields.first { $0.name == "q" }?.value
        let visible = query == nil || query == "demo"
        let rows = visible ? Array(created.values.prefix(1)).map(row) : []
        return try json(["items":rows,"nextCursor":NSNull()])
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
