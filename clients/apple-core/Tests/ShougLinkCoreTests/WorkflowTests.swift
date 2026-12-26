import CoreImage
import CryptoKit
import Foundation
import Testing
@testable import ShougLinkCore

private let metadata = [
    "issuerHost":"synthetic.cloudflareaccess.com", "clientID":"test-apple", "resourcePath":"/api/v1",
    "authorizationPath":"/authorize", "tokenPath":"/token", "revocationPath":"/revoke",
]
private let id = "01940000-0000-7000-8000-000000000001"
private let body = """
{"id":"\(id)","shortUrl":"https://short.test/example","slug":"example","destinationUrl":"https://site.test/path?private",
 "status":"active","revision":1,"createdAt":"2026-12-12T00:00:00.000Z"}
"""
private let authorization = #"{"access_token":"oauth:next","refresh_token":"rotated","token_type":"Bearer","expires_in":900}"#
private func json(_ text: String, status: Int = 200) -> Reply {
    Reply(status: status, contentType: "application/json; charset=utf-8", data: Data(text.utf8), etag: "\"sl-\(id)-v1\"")
}
private func credential(expired: Bool = false) -> Credentials {
    Credentials(access: "test", refresh: "renew", expires: Date().addingTimeInterval(expired ? -60 : 900))
}
private func fields(_ request: URLRequest) -> [String:String] {
    var components = URLComponents()
    components.percentEncodedQuery = String(data: request.httpBody ?? Data(), encoding: .utf8)
    return Dictionary(uniqueKeysWithValues: (components.queryItems ?? []).map { ($0.name, $0.value ?? "") })
}

private final class Memory: CredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: Credentials?
    init(_ value: Credentials? = nil) { self.value = value }
    func read() -> Credentials? { lock.withLock { value } }
    func save(_ credentials: Credentials) { lock.withLock { value = credentials } }
    func clear() { lock.withLock { value = nil } }
}

private actor Fixture: HTTPTransport {
    var requests: [URLRequest] = []
    private let reply: @Sendable (URLRequest) async throws -> Reply
    init(_ reply: @escaping @Sendable (URLRequest) async throws -> Reply) { self.reply = reply }
    func send(_ request: URLRequest, limit: Int) async throws -> Reply {
        requests.append(request)
        return try await reply(request)
    }
}

@Test func metadataAndInput() throws {
    for entry in [
        ("issuerHost","other.test"), ("issuerHost","a.cloudflareaccess.com.evil.test"),
        ("resourcePath","/internal"), ("authorizationPath","//external.test"), ("tokenPath","/authorize"),
        ("revocationPath","/token"), ("clientSecret","hidden"),
    ] {
        var changed = metadata
        changed[entry.0] = entry.1
        #expect(throws: LinkError.unconfigured) { try PublicClient(changed) }
    }
    let profile = try PublicClient(metadata)
    #expect(throws: LinkError.unconfigured) {
        try KeychainStore(profile: profile, role: .app, teamPrefix: "")
    }
    for url in ["file:///secret","javascript:alert(1)","https://user:pass@example.test",
                "https://example.test/\nunsafe","http://example.test/path with spaces","https:missing-host","ftp://a.test"] {
        #expect(throws: LinkError.input) { try CreateLink(destination: url) }
    }
    let first = try CreateLink(destination: " https://site.test/a ")
    let second = try CreateLink(destination: "https://site.test/a", slug: "b")
    var keys = CreationKeys()
    let key = keys.key(for: first)
    #expect(keys.key(for: second) != key)
    keys.complete(second)
    #expect(keys.key(for: first) == key)
    keys.complete(first)
    #expect(keys.key(for: first) != key)
    #expect(credential().shared.refresh == nil)
}

@Test func managedOpaqueTokensAreBounded() {
    func accepted(_ value: String) -> Bool {
        Credentials(access: value, refresh: nil, expires: Date().addingTimeInterval(600)).valid
    }
    let longest = "oauth:" + String(repeating: "x", count: 8186)
    #expect(accepted(longest))
    #expect(accepted("test.unprefixed"))
    for bad in ["", "=", "oauth:=", "oauth:a=b", "oauth:", "OAuth:x", "other:x", "oauth:a:b", "oauth: x", "oauth:x\r\n", longest + "x"] {
        #expect(!accepted(bad))
    }
}

@Test func callbackExactness() throws {
    let profile = try PublicClient(metadata)
    let flow = try Authorization(client: profile)
    let query = try #require(URLComponents(url: flow.url, resolvingAgainstBaseURL: false)?.queryItems)
    let params = Dictionary(uniqueKeysWithValues: query.map { ($0.name, $0.value ?? "") })
    let expected = Data(SHA256.hash(data: Data(flow.verifier.utf8))).base64EncodedString()
        .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "=", with: "")
    #expect(params["code_challenge_method"] == "S256")
    #expect(params["code_challenge"] == expected)
    #expect(params["resource"] == profile.resource)
    #expect(params["redirect_uri"] == PublicClient.redirect)
    #expect(!flow.url.absoluteString.contains(flow.verifier))
    let good = PublicClient.redirect + "?state=" + flow.state + "&code=synthetic"
    #expect(try flow.exchange(URL(string: good)!)["code_verifier"] == flow.verifier)
    for bad in [good + "&code=x",good + "&state=x",good + "&iss=other",good + "#x",good + "&error=denied",
                good.replacingOccurrences(of: flow.state, with: "bad"),good.replacingOccurrences(of: "/callback", with: "/other")] {
        #expect(throws: LinkError.callback) { try flow.exchange(URL(string: bad)!) }
    }
}

@Test func macOSHasItsOwnCallbackAndPrivateStore() throws {
    let desktop = try PublicClient(metadata, application: .macOS)
    let phone = try PublicClient(metadata)
    #expect(desktop.account != phone.account)
    #expect(desktop.callback == "org.shoug.link.macos.staging:/oauth/callback")
    #expect(phone.callback == "org.shoug.link.staging:/oauth/callback")
    #expect(throws: LinkError.unconfigured) {
        try KeychainStore(profile: desktop, role: .extensionReader, teamPrefix: "SYNTHETIC1.")
    }
    // Construct the descriptors without opening a real Keychain.
    _ = try KeychainStore(profile: desktop, role: .app, teamPrefix: "SYNTHETIC1.")
    _ = try KeychainStore(profile: phone, role: .extensionReader, teamPrefix: "SYNTHETIC1.")
    for (expected, other) in [(desktop,phone),(phone,desktop)] {
        let flow = try Authorization(client: expected)
        let values = URLComponents(url: flow.url, resolvingAgainstBaseURL: false)?.queryItems
        #expect(values?.first(where: { $0.name == "redirect_uri" })?.value == expected.callback)
        let suffix = "?state=\(flow.state)&code=synthetic"
        let grant = try flow.exchange(URL(string: expected.callback + suffix)!)
        #expect(grant["redirect_uri"] == expected.callback)
        #expect(throws: LinkError.callback) { try flow.exchange(URL(string: other.callback + suffix)!) }
    }
}

@Test func signInCreateSearchGetAndSignOut() async throws {
    let store = Memory()
    let profile = try PublicClient(metadata)
    let transport = Fixture { request in
        #expect(!request.httpShouldHandleCookies)
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(request.url?.scheme == "https")
        if request.url?.host == metadata["issuerHost"] {
            #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
            let params = fields(request)
            #expect(params["client_id"] == profile.clientID)
            if request.url == profile.token {
                #expect(params["resource"] == profile.resource)
                #expect(params["redirect_uri"] == PublicClient.redirect)
                #expect(params["code"] == "demo")
                #expect(params["code_verifier"]?.count == 43)
                return json(authorization)
            }
            #expect(request.url == profile.revocation)
            #expect(params["token_type_hint"] != nil)
            return json("{}")
        }
        #expect(request.url?.host == PublicClient.origin.host)
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer oauth:next")
        if request.httpMethod == "POST" { return json(body, status: 201) }
        if request.url?.lastPathComponent == id { return json(body) }
        #expect(request.url!.absoluteString.contains("q=a%2Bb%20%26c"))
        return json(#"{"items":["# + body + #"],"nextCursor":"opaque"}"#)
    }
    let client = LinkClient(profile: profile, role: .app, store: store, transport: transport)
    #expect(try await client.connection() == .signedOut)
    try await client.signIn { url in
        let values = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!
        let state = values.first { $0.name == "state" }!.value!
        return URL(string: PublicClient.redirect + "?code=demo&state=" + state)!
    }
    #expect(try await client.connection() == .connected)
    #expect(store.read()?.refresh == "rotated")
    let created = try await client.create(CreateLink(destination: "https://site.test/path?private"), key: UUID())
    let found = try await client.list(query: "a+b &c", favorites: true)
    #expect(found.links == [created])
    #expect(found.nextCursor == "opaque")
    #expect(created.host == "site.test")
    #expect(try await client.get(id: id) == created)
    #expect(try await client.signOut())
    #expect(store.read() == nil)
    #expect(await transport.requests.count == 6)
}

@Test func concurrentRotationAndReplay() async throws {
    let profile = try PublicClient(metadata)
    let transport = Fixture { req in
        if req.url == profile.token {
            let params = fields(req)
            #expect(params["grant_type"] == "refresh_token")
            #expect(params["refresh_token"] == "renew")
            #expect(params["resource"] == profile.resource)
            return json(authorization)
        }
        if req.value(forHTTPHeaderField: "Authorization") == "Bearer test" { return json("{}", status: 401) }
        return json(body, status: 201)
    }
    let client = LinkClient(profile: profile, role: .app, store: Memory(credential()), transport: transport)
    let input = try CreateLink(destination: "https://site.test/path?private")
    let key = UUID()
    async let left = client.create(input, key: key)
    async let right = client.create(input, key: key)
    let pair = try await (left,right)
    #expect(pair.0 == pair.1)
    let calls = await transport.requests
    #expect(calls.filter { $0.url == profile.token }.count == 1)
    let writes = calls.filter { $0.url != profile.token }
    #expect(writes.count >= 3)
    #expect(Set(writes.map(\.httpBody)).count == 1)
    #expect(writes.allSatisfy { $0.value(forHTTPHeaderField: "Idempotency-Key") == key.uuidString.lowercased() })
}

private actor Gate {
    private var started = false
    private var listener: CheckedContinuation<Void, Never>?
    private var paused: CheckedContinuation<Void, Never>?
    func suspend() async {
        started = true
        listener?.resume()
        await withCheckedContinuation { paused = $0 }
    }
    func wait() async {
        if !started { await withCheckedContinuation { listener = $0 } }
    }
    func finish() { paused?.resume() }
}

@Test func delayedRefreshCannotUndoLogout() async throws {
    let gate = Gate()
    let profile = try PublicClient(metadata)
    let store = Memory(credential(expired: true))
    let transport = Fixture { req in
        if req.url == profile.token { await gate.suspend(); return json(authorization) }
        return json("{}")
    }
    let client = LinkClient(profile: profile, role: .app, store: store, transport: transport)
    let task = Task { try await client.restoreConnection() }
    await gate.wait()
    #expect(try await client.signOut())
    await gate.finish()
    await #expect(throws: LinkError.signIn) { try await task.value }
    #expect(store.read() == nil)
    #expect(try await client.connection() == .signedOut)
}

@Test func extensionNeverRefreshesOrChangesCredentials() async throws {
    let profile = try PublicClient(metadata)
    let store = Memory(credential(expired: true).shared)
    let transport = Fixture { _ in json("{}", status: 401) }
    let client = LinkClient(profile: profile, role: .extensionReader, store: store, transport: transport)
    await #expect(throws: LinkError.signIn) { try await client.list() }
    await #expect(throws: LinkError.signIn) { try await client.signOut() }
    await #expect(throws: LinkError.signIn) { try await client.signIn { $0 } }
    #expect(await transport.requests.isEmpty)
    store.save(credential().shared)
    await #expect(throws: LinkError.signIn) { try await client.get(id: id) }
    #expect(await transport.requests.count == 1)
    #expect(store.read()?.access == "test")
}

@Test func responseValidationAndRedaction() async throws {
    let profile = try PublicClient(metadata)
    for bad in [
        json(body.replacingOccurrences(of: "https://short.test", with: "javascript:")),
        json(body.replacingOccurrences(of: "active", with: "deleted")),
        json(body.replacingOccurrences(of: "example", with: "EXAMPLE")),
        json(body.replacingOccurrences(of: #""revision":1"#, with: #""revision":2"#)),
        json(body.replacingOccurrences(of: id, with: "01940000-0000-7000-8000-000000000002")),
        Reply(status: 200, contentType: "text/html", data: Data("private".utf8)),
        Reply(status: 200, contentType: "application/json", data: Data(body.utf8), etag: "W/\"1\""),
    ] {
        let client = LinkClient(profile: profile, role: .app, store: Memory(credential()), transport: Fixture { _ in bad })
        await #expect(throws: LinkError.invalid) { try await client.get(id: id) }
    }
    let store = Memory(credential(expired: true))
    let invalid = authorization.replacingOccurrences(of: "900", with: "0")
    let denied = LinkClient(profile: profile, role: .app, store: store, transport: Fixture { _ in json(invalid) })
    await #expect(throws: LinkError.authentication) { try await denied.list() }
    #expect(store.read()?.access == "test")
    #expect(!LinkError.message(NSError(domain: "private", code: 2)).contains("private"))
}

@Test func creationBindsCustomSlug() async throws {
    let client = LinkClient(profile: try PublicClient(metadata), role: .app, store: Memory(credential()),
                            transport: Fixture { _ in json(body, status: 201) })
    let destination = "https://site.test/path?private"
    let created = try await client.create(CreateLink(destination: destination, slug: "EXAMPLE"), key: UUID())
    #expect(created.shortURL.lastPathComponent == "example")
    let other = try CreateLink(destination: destination, slug: "other")
    await #expect(throws: LinkError.uncertain) { try await client.create(other, key: UUID()) }
}

@Test func readableQR() throws {
    let item = try ShortLink(json(body).decode(LinkResponse.self))
    let png = try QRCode.png(for: item)
    let image = try #require(CIImage(data: png))
    let detector = try #require(CIDetector(ofType: CIDetectorTypeQRCode,
                                           context: CIContext(options: [.useSoftwareRenderer:true]), options: nil))
    let feature = try #require(detector.features(in: image).first as? CIQRCodeFeature)
    #expect(feature.messageString == item.shortURL.absoluteString)
}

@Test func neverDistributeANoncanonicalShortURL() throws {
    for value in [
        "https://short.test/wrong", "https://short.test:443/example",
        "https://short.test/example?token=private", "https://short.test/example#other",
        "https://short.test/example/", "https://short.test/ex%61mple",
        "https://bad_domain.test/example", "https://short.test/../example", "https://localhost/example",
    ] {
        let row = try json(body.replacingOccurrences(of: "https://short.test/example", with: value)).decode(LinkResponse.self)
        #expect(throws: LinkError.invalid) { try ShortLink(row) }
    }
}
