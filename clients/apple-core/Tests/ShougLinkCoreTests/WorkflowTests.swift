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
private let autoBody = body.replacingOccurrences(of: "example", with: "demo01")
private let listBody = autoBody.replacingOccurrences(of: #""revision":1"#,
    with: #""revision":1,"isFavorite":true,"etag":"\"sl-\#(id)-v1\"""#)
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
    let key = try keys.attempt(for: first).id
    #expect(try keys.attempt(for: second).id != key)
    keys.complete(second)
    #expect(try keys.attempt(for: first).id == key)
    keys.complete(first)
    #expect(try keys.attempt(for: first).id != key)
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
        if request.httpMethod == "POST" { return json(autoBody, status: 201) }
        if request.url?.lastPathComponent == id { return json(autoBody) }
        #expect(request.url!.absoluteString.contains("q=a%2Bb%20%26c"))
        return json(#"{"items":["# + listBody + #"],"nextCursor":"opaque"}"#)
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
    #expect(found.links.count == 1)
    let listed = try #require(found.links.first)
    #expect(listed.id == created.id && listed.shortURL == created.shortURL)
    #expect(listed.title == created.title && listed.host == created.host)
    #expect(listed.period == .unknown && created.period == nil)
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
        return json(autoBody, status: 201)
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

@Test func creationConfirmsTheReviewedDestination() async throws {
    let original = "https://site.test/path?private"
    for destination in ["https://other.test/path?private", "http://site.test/path?private",
                        "https://site.test:8443/path?private", "https://site.test/other?private",
                        "https://site.test/path", "https://site.test/path?private#other"] {
        let reply = json(autoBody.replacingOccurrences(of: original, with: destination), status: 201)
        let transport = Fixture { _ in reply }
        let client = LinkClient(profile: try PublicClient(metadata), role: .app,
                                store: Memory(credential()), transport: transport)
        let input = try CreateLink(destination: original)
        await #expect(throws: LinkError.uncertain) { try await client.create(input, key: UUID()) }
        #expect(await transport.requests.count == 1)
    }
    let later = Reply(status: 201, contentType: "application/json",
                      data: Data(autoBody.replacingOccurrences(of: #""revision":1"#, with: #""revision":2"#).utf8),
                      etag: "\"sl-\(id)-v2\"")
    let client = LinkClient(profile: try PublicClient(metadata), role: .app,
                            store: Memory(credential()), transport: Fixture { _ in later })
    let input = try CreateLink(destination: original)
    await #expect(throws: LinkError.uncertain) { try await client.create(input, key: UUID()) }
}

@Test func creationAcceptsWebSerializationWithoutLosingSeparators() throws {
    for (raw, serialized) in [
        ("HTTPS://SITE.test:443", "https://site.test/"),
        ("http://site.test:80/path/../記事", "http://site.test/%E8%A8%98%E4%BA%8B"),
        ("https://例え.テスト/a?foo=it's#read", "https://xn--r8jz45g.xn--zckzah/a?foo=it%27s#read"),
        ("https://site.test/a%2Fb?c=%26d#e", "https://site.test/a%2Fb?c=%26d#e"),
        ("https://%73ite.test/a/%2e/b", "https://site.test/a/b"),
        ("https://site.test/a/.%2E/b[c]", "https://site.test/b[c]"),
        ("https://site.test/../x//y/%2e%2e", "https://site.test/x//"),
        ("https://site.test/x/%2e%2Fy/.", "https://site.test/x/%2e%2Fy/"),
    ] {
        #expect(try CreateLink(destination: raw).matchesDestination(serialized))
    }
    let input = try CreateLink(destination: "https://site.test/a%2Fb?c=%26d#e")
    #expect(!input.matchesDestination("https://site.test/a/b?c=%26d#e"))
    #expect(!input.matchesDestination("https://site.test/a%2Fb?c=&d#e"))
    for (literal, escaped) in [("/?x=a[b]", "/?x=a%5Bb%5D"), ("/a#b#c", "/a#b%23c"),
                               ("/foo%xx", "/foo%25xx"), ("/a|b", "/a%7Cb")] {
        let source = try CreateLink(destination: "https://site.test" + literal)
        #expect(source.matchesDestination(source.destinationUrl))
        #expect(!source.matchesDestination("https://site.test" + escaped))
    }
}

@Test func addressLiteralsMatchTheAPIAndReuseTheFirstAttempt() throws {
    var keys = CreationKeys()
    for (input, canonical) in [
        ("[2001:0DB8:0000:0000:0000:0000:0000:0001]:443", "[2001:db8::1]"),
        ("[2001:0:0:1:0:0:2:3]:8443", "[2001::1:0:0:2:3]:8443"),
        ("[2001:db8::1:2:3:4:5]", "[2001:db8:0:1:2:3:4:5]"),
        ("[0:0:0:0:0:0:0:0]", "[::]"),
        ("[2001:db8:0:0:0:0:0:0]", "[2001:db8::]"),
        ("[::ffff:192.0.2.1]", "[::ffff:c000:201]"),
        ("192.0.2.1:8443", "192.0.2.1:8443"),
        ("192.0.2.1.", "192.0.2.1"),
    ] {
        let original = try CreateLink(destination: "https://\(input)/a%2Fb?q=[1]#part")
        let normalized = try CreateLink(destination: "https://\(canonical)/a%2Fb?q=[1]#part")
        #expect(original.matchesDestination(normalized.destinationUrl))
        #expect(try keys.attempt(for: original).id == keys.attempt(for: normalized).id)
    }
    let first = try CreateLink(destination: "https://[2001:db8::1]/")
    #expect(!first.matchesDestination("https://[2001:db8::2]/"))
    #expect(!first.matchesDestination("https://[2001:db8::1]:8443/"))
}

@MainActor
@Test func ambiguousAddressesAreRejectedBeforeSending() async throws {
    let fixture = Fixture { _ in json(autoBody, status: 201) }
    let client = LinkClient(profile: try PublicClient(metadata), role: .app,
                            store: Memory(credential()), transport: fixture)
    for host in ["192.0.02.01", "192.0.2", "3221225985", "0xc0000201", "192.0.2.0x01", "192.0.2.256",
                 "[::ffff:192.0.02.1]", "[2001:db8::1%25scope]", "[2001::db8::1]"] {
        let form = CreationForm()
        form.destination = "https://\(host)/"
        await form.submit(using: client)
        #expect(form.error == .input && !form.hasUnconfirmed)
    }
    #expect(await fixture.requests.isEmpty)
}

@Test func unexpectedCreationSettingsAndMismatchedFavoritesAreNotDistributed() async throws {
    let profile = try PublicClient(metadata)
    let input = try CreateLink(destination: "https://site.test/path?private")
    var unexpected = [body]
    for extra in [
        #""folderId":"\#(id)""#, #""tagIds":["\#(id)"]"#, #""passwordProtected":true"#,
        #""usageLimit":{"maxCount":1,"requiresConfirmation":true}"#,
    ] {
        unexpected.append(autoBody.replacingOccurrences(of: #""revision":1"#, with: #""revision":1,"# + extra))
    }
    for value in unexpected {
        let client = LinkClient(profile: profile, role: .app, store: Memory(credential()),
                                transport: Fixture { _ in json(value, status: 201) })
        await #expect(throws: LinkError.uncertain) { try await client.create(input, key: UUID()) }
    }
    for row in [listBody.replacingOccurrences(of: "true", with: "false"),
                listBody.replacingOccurrences(of: "v1", with: "v2"),
                listBody.replacingOccurrences(of: #""isFavorite":true,"#, with: "")] {
        let client = LinkClient(profile: profile, role: .app, store: Memory(credential()),
                                transport: Fixture { _ in json(#"{"items":["# + row + #"],"nextCursor":null}"#) })
        await #expect(throws: LinkError.invalid) { try await client.list(favorites: true) }
    }
}

private func periodInList(_ settings: String) async throws -> PublicationPeriod {
    let row = listBody.replacingOccurrences(of: #""revision":1"#, with: #""revision":1,"# + settings)
    let client = LinkClient(profile: try PublicClient(metadata), role: .app, store: Memory(credential()),
                            transport: Fixture { _ in json(#"{"items":["# + row + #"],"nextCursor":null}"#) })
    let page = try await client.list(favorites: true)
    return try #require(page.links.first?.period)
}

@Test func listShowsThePublicationWindowAtItsExactBoundaries() async throws {
    let midnight = try Date.ISO8601FormatStyle().parse("2028-02-29T00:00:00Z")
    let start = midnight.addingTimeInterval(0.002)
    let end = midnight.addingTimeInterval(0.300)
    let window = try await periodInList(#""startsAt":"2028-02-29T00:00:00.002Z","expiresAt":"2028-02-29T00:00:00.300Z""#)
    #expect(window.notice(at: midnight) == .upcoming(start))
    #expect(window.notice(at: start) == .ends(end))
    #expect(window.notice(at: end.addingTimeInterval(-0.001)) == .ends(end))
    #expect(window.notice(at: end) == .expired(end))
    let since = try await periodInList(#""startsAt":"2028-02-29T00:00:00.002Z","expiresAt":null"#)
    #expect(since.notice(at: midnight) == .upcoming(start))
    #expect(since.notice(at: start) == nil)
    let until = try await periodInList(#""startsAt":null,"expiresAt":"2028-02-29T00:00:00.300Z""#)
    #expect(until.notice(at: start) == .ends(end))
    #expect(until.notice(at: end) == .expired(end))
    let open = try await periodInList(#""startsAt":null,"expiresAt":null"#)
    #expect(open.notice(at: midnight) == nil)
    #expect(try ShortLink(json(body).decode(LinkResponse.self)).period == nil)
}

@Test func missingOrInvalidPublicationSettingsAreNeverAnOpenWindow() async throws {
    for settings in [
        #""startsAt":null"#, #""expiresAt":null"#, #""startsAt":null,"expiresAt":0"#,
        #""startsAt":null,"expiresAt":"2027-02-29T00:00:00.000Z""#,
        #""startsAt":null,"expiresAt":"2026-01-01T00:00:60.000Z""#,
        #""startsAt":"2026-01-01T00:00:00Z","expiresAt":null"#,
        #""startsAt":"2026-01-01T00:00:00.000+09:00","expiresAt":null"#,
        #""startsAt":"1969-12-31T23:59:59.999Z","expiresAt":null"#,
        #""startsAt":"2026-01-01T00:00:00.000Z","expiresAt":"2026-01-01T00:00:00.000Z""#,
        #""startsAt":"2026-01-01T00:00:00.001Z","expiresAt":"2026-01-01T00:00:00.000Z""#,
    ] {
        let period = try await periodInList(settings)
        #expect(period.notice(at: .now) == .unknown)
    }
}

@Test func exactAddressLooksPastOtherHostsAndPreservesOrdinaryTextSearch() async throws {
    let first = listBody.replacingOccurrences(of: id, with: "01940000-0000-7000-8000-000000000002")
        .replacingOccurrences(of: "short.test", with: "other.test")
        .replacingOccurrences(of: "https://site.test/path?private", with: "https://short.test/demo01")
    let target = "https://short.test/demo01"
    let fixture = Fixture { request in
        let items = URLComponents(url: try #require(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(items.contains(URLQueryItem(name: "favorite", value: "true")))
        #expect(items.contains(URLQueryItem(name: "status", value: "active")))
        if items.contains(URLQueryItem(name: "q", value: target)) {
            return json(#"{"items":[\#(first)],"nextCursor":null}"#)
        }
        #expect(items.contains(URLQueryItem(name: "q", value: "demo01")))
        if items.contains(URLQueryItem(name: "cursor", value: "another")) {
            return json(#"{"items":[\#(listBody)],"nextCursor":"more"}"#)
        }
        return json(#"{"items":[\#(first)],"nextCursor":"another"}"#)
    }
    let client = LinkClient(profile: try PublicClient(metadata), role: .app, store: Memory(credential()), transport: fixture)
    let exact = LinkSearch(query: " HTTPS://Short.Test/DEMO01 ", favorites: true, matchShortURL: true)
    let found = try await exact.load(using: client)
    #expect(found.links.map(\.id) == [id])
    #expect(found.links.first?.shortURL.absoluteString == target && found.next == nil)
    #expect(await fixture.requests.count == 2)
    let text = try await LinkSearch(query: target, favorites: true, matchShortURL: false).load(using: client)
    #expect(text.links.map(\.shortURL.absoluteString) == ["https://other.test/demo01"])
    let slug = try await client.list(query: "demo01", favorites: true)
    #expect(slug.links == text.links && slug.nextCursor == "another")
    #expect(await fixture.requests.count == 4)
}

@Test func addressScansHaveABoundAndCanContinue() async throws {
    let fixture = Fixture { request in
        let items = URLComponents(url: try #require(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        let index = Int(items.first { $0.name == "cursor" }?.value ?? "0") ?? 0
        let row = listBody.replacingOccurrences(of: "short.test", with: "\(index).example.test")
            .replacingOccurrences(of: id, with: String(format: "01940000-0000-7000-8000-%012d", index))
        return json(#"{"items":[\#(row)],"nextCursor":"\#(index + 1)"}"#)
    }
    let client = LinkClient(profile: try PublicClient(metadata), role: .app, store: Memory(credential()), transport: fixture)
    let target = "https://3.example.test/demo01"
    let partial = try await LinkSearch(query: target, matchShortURL: true).load(using: client)
    #expect(partial.links.isEmpty && partial.next?.cursor == "3")
    #expect(await fixture.requests.count == 3)
    let next = try #require(partial.next)
    let remaining = try await next.load(using: client)
    #expect(remaining.links.map(\.shortURL.absoluteString) == [target] && remaining.next == nil)
    #expect(await fixture.requests.count == 4)
}

@Test func cancellingAnAddressSearchStopsAtTheCurrentPage() async throws {
    let fixture = Fixture { _ in
        withUnsafeCurrentTask { $0?.cancel() }
        return json(#"{"items":[\#(listBody)],"nextCursor":"more"}"#)
    }
    let client = LinkClient(profile: try PublicClient(metadata), role: .app, store: Memory(credential()), transport: fixture)
    let lookup = LinkSearch(query: "https://other.test/demo01", matchShortURL: true)
    let search = Task { try await lookup.load(using: client) }
    await #expect(throws: CancellationError.self) { try await search.value }
    #expect(await fixture.requests.count == 1)
}

@Test func addressSearchNeverSubstitutesSimilarOrAmbiguousLinks() async throws {
    let profile = try PublicClient(metadata)
    let target = "https://short.test/demo01"
    let anotherID = "01940000-0000-7000-8000-000000000002"
    let duplicate = listBody.replacingOccurrences(of: id, with: anotherID)
    let otherHost = listBody.replacingOccurrences(of: "short.test", with: "other.test")
    let similar = duplicate.replacingOccurrences(of: "demo01", with: "demo010")
    let none = LinkClient(profile: profile, role: .app, store: Memory(credential()),
                          transport: Fixture { _ in json(#"{"items":[\#(otherHost),\#(similar)],"nextCursor":null}"#) })
    let lookup = LinkSearch(query: target, matchShortURL: true)
    let page = try await lookup.load(using: none)
    #expect(page.links.isEmpty && page.next == nil)
    for items in [listBody + "," + duplicate, otherHost.replacingOccurrences(of: "v1", with: "v2")] {
        let client = LinkClient(profile: profile, role: .app, store: Memory(credential()),
                                transport: Fixture { _ in json(#"{"items":[\#(items)],"nextCursor":null}"#) })
        await #expect(throws: LinkError.invalid) { try await lookup.load(using: client) }
    }
    let cycle = Fixture { request in
        let cursor = request.url?.query?.contains("cursor=first") == true ? "second" : "first"
        return json(#"{"items":[\#(otherHost)],"nextCursor":"\#(cursor)"}"#)
    }
    let looping = LinkClient(profile: profile, role: .app, store: Memory(credential()), transport: cycle)
    await #expect(throws: LinkError.repeatedCursor) { try await lookup.load(using: looping) }
}

@Test func defaultListSearchKeepsDestinationURLsAsText() async throws {
    let destination = "https://source.test/article"
    let row = listBody.replacingOccurrences(of: "https://site.test/path?private", with: destination)
    let fixture = Fixture { request in
        let fields = URLComponents(url: try #require(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(fields.contains(URLQueryItem(name: "q", value: destination)))
        return json(#"{"items":[\#(row)],"nextCursor":null}"#)
    }
    let client = LinkClient(profile: try PublicClient(metadata), role: .app, store: Memory(credential()), transport: fixture)
    for favorites in [false, true] {
        let found = try await client.list(query: destination, favorites: favorites)
        #expect(found.links.map(\.shortURL.absoluteString) == ["https://short.test/demo01"])
    }
    #expect(await fixture.requests.count == 2)
}

@Test func shortcutUsesTextUnlessAnExactPrimaryURLWasRequested() async throws {
    let address = "https://source.test/article"
    let other = listBody.replacingOccurrences(of: "https://site.test/path?private", with: address)
    let fixture = Fixture { request in
        let fields = URLComponents(url: try #require(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        let query = fields.first { $0.name == "q" }?.value
        if query == "article" {
            #expect(fields.contains(URLQueryItem(name: "favorite", value: "true")))
            return json(#"{"items":[\#(other)],"nextCursor":null}"#)
        }
        #expect(!fields.contains { $0.name == "favorite" })
        if query == nil { return json(#"{"items":[],"nextCursor":null}"#) }
        #expect(query == address)
        return json(#"{"items":[\#(other)],"nextCursor":"more"}"#)
    }
    let client = LinkClient(profile: try PublicClient(metadata), role: .app, store: Memory(credential()), transport: fixture)
    let recent = try await LinkSearch.shortcutResults(query: nil, using: client)
    #expect(recent.isEmpty)
    let text = try await LinkSearch.shortcutResults(query: address, using: client)
    #expect(text.map(\.id) == [id])
    let exact = try await LinkSearch.shortcutResults(query: address, favorites: true, matchShortURL: true, using: client)
    #expect(exact.isEmpty)
    for query in [nil, "", "article", "http://source.test/article", address + "/", address + "?q=private",
                  address + "#part", address + "/other", " " + address, address + "\n"] {
        await #expect(throws: LinkSearch.ShortcutFailure.invalidAddress) {
            try await LinkSearch.shortcutResults(query: query, matchShortURL: true, using: client)
        }
    }
    #expect(await fixture.requests.count == 3)
}

@Test func shortcutDistinguishesAMatchAtSixtyFromAnUnfinishedSearch() async throws {
    let fixture = Fixture { request in
        let fields = URLComponents(url: try #require(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(fields.contains(URLQueryItem(name: "limit", value: "20")))
        #expect(fields.contains(URLQueryItem(name: "favorite", value: "true")))
        #expect(fields.contains(URLQueryItem(name: "q", value: "demo01")))
        let offset = try #require(Int(fields.first { $0.name == "cursor" }?.value ?? "0"))
        let rows = (1...20).map { index in
            listBody.replacingOccurrences(of: "short.test", with: "\(offset + index).example.test")
                .replacingOccurrences(of: id, with: String(format: "01940000-0000-7000-8000-%012d", offset + index))
        }.joined(separator: ",")
        return json(#"{"items":[\#(rows)],"nextCursor":"\#(offset + 20)"}"#)
    }
    let client = LinkClient(profile: try PublicClient(metadata), role: .app, store: Memory(credential()), transport: fixture)
    let found = try await LinkSearch.shortcutResults(query: "HTTPS://60.EXAMPLE.TEST/DEMO01",
                                                     favorites: true, matchShortURL: true, using: client)
    #expect(found.map(\.shortURL.absoluteString) == ["https://60.example.test/demo01"])
    #expect(await fixture.requests.count == 3)
    await #expect(throws: LinkSearch.ShortcutFailure.moreCandidates) {
        try await LinkSearch.shortcutResults(query: "https://61.example.test/demo01", favorites: true,
                                             matchShortURL: true, using: client)
    }
    #expect(LinkSearch.ShortcutFailure.moreCandidates.localizedDescription.contains("続きを検索"))
    #expect(await fixture.requests.count == 6)
}

@Test func repeatedCursorsAreDetectedAcrossAutomaticAndManualPages() async throws {
    for exact in [false, true] {
        let fixture = Fixture { request in
            let fields = URLComponents(url: try #require(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
            let value = fields.first { $0.name == "cursor" }?.value ?? "0"
            let current = try #require(Int(value))
            let next = current == 4 ? 1 : current + 1
            return json(#"{"items":[\#(listBody)],"nextCursor":"\#(next)"}"#)
        }
        let client = LinkClient(profile: try PublicClient(metadata), role: .app, store: Memory(credential()), transport: fixture)
        var search = LinkSearch(query: "https://other.test/demo01", matchShortURL: exact)
        for _ in 0..<(exact ? 1 : 4) {
            let page = try await search.load(using: client)
            search = try #require(page.next)
        }
        let final = search
        await #expect(throws: LinkError.repeatedCursor) { try await final.load(using: client) }
        #expect(await fixture.requests.count == 5)
    }
}

@Test func onlyCanonicalPublicAddressShapesTriggerAnExactLookup() {
    let longLabel = String(repeating: "a", count: 63)
    let domain = [longLabel, longLabel, longLabel, String(longLabel.prefix(61))].joined(separator: ".")
    let path = "/" + String(repeating: "b", count: 64)
    let longest = "https://" + domain + path
    #expect(ShortLink.address(in: longest)?.absoluteString == longest)
    #expect(!LinkSearch.acceptsText(longest))
    let prefix = "https://\(longLabel).\(longLabel)."
    for length in 256...257 {
        let tail = String(longLabel.prefix(length - prefix.count - path.count))
        let address = prefix + tail + path
        #expect(address.utf16.count == length)
        #expect(ShortLink.address(in: address)?.absoluteString == address)
        #expect(LinkSearch.acceptsText(address) == (length == 256))
    }
    for value in [longest + "c", "short.test/guide", "http://short.test/guide", "https://short.test:443/guide",
                  "https://short.test/guide?token", "https://short.test/guide#section", "https://short.test/guide/",
                  "https://short.test/%67uide", "https://short.test/a/guide", "https://user@short.test/guide",
                  "https://short.test/K", "https://short.test/../guide", "https://short.1test/guide"] {
        #expect(ShortLink.address(in: value) == nil)
    }
}

@Test func titleAndSlugBelongToTheSameCreationAttempt() async throws {
    let destination = "https://site.test/path?private"
    let input = try CreateLink(destination: destination, slug: "EXAMPLE", title: "  旅行 🗾  ")
    let transport = Fixture { _ in json(body, status: 201) }
    let client = LinkClient(profile: try PublicClient(metadata), role: .app,
                            store: Memory(credential()), transport: transport)
    var keys = CreationKeys()
    let key = try keys.attempt(for: input).id
    let changed = try CreateLink(destination: destination, slug: "example", title: "旅行")
    #expect(try keys.attempt(for: changed).id != key)
    let retry = try CreateLink(destination: destination, slug: "example", title: "旅行 🗾")
    #expect(try keys.attempt(for: retry).id == key)
    let equivalent = try CreateLink(destination: "https://SITE.test:443/path?private", slug: "example", title: "旅行 🗾")
    let replay = try keys.attempt(for: equivalent)
    #expect(replay.id == key && replay.input.destinationUrl == destination)
    _ = try await client.create(input, key: key)
    _ = try await client.create(retry, key: key)
    let writes = await transport.requests
    #expect(writes.count == 2)
    #expect(writes[0].httpBody == writes[1].httpBody)
    let sent = try JSONDecoder().decode([String:String].self, from: #require(writes[0].httpBody))
    #expect(sent == ["destinationUrl":destination, "slug":"example", "title":"旅行 🗾"])
    let unnamed = try CreateLink(destination: destination, title: "  ")
    #expect(unnamed.title == nil)
    _ = try CreateLink(destination: destination, title: String(repeating: "🗾", count: 256))
    #expect(throws: LinkError.input) {
        try CreateLink(destination: destination, title: String(repeating: "🗾", count: 257))
    }
    let composed = try CreateLink(destination: "https://site.test/café")
    let decomposed = try CreateLink(destination: "https://site.test/cafe\u{301}")
    #expect(try keys.attempt(for: composed).id != keys.attempt(for: decomposed).id)
}

@Test func retryWindowIsMeasuredFromFirstSend() throws {
    let input = try CreateLink(destination: "https://site.test/first")
    let start = ContinuousClock.now
    var keys = CreationKeys()
    let key = try keys.attempt(for: input, now: start).id
    let later = try CreateLink(destination: input.destinationUrl, slug: "second")
    let laterKey = try keys.attempt(for: later, now: start + .seconds(3600)).id
    #expect(try keys.attempt(for: input, now: start + .seconds(82_799)).id == key)
    #expect(keys.newestFirst == [later, input])
    #expect(throws: LinkError.retryExpired) {
        _ = try keys.attempt(for: input, now: start + .seconds(82_800))
    }
    #expect(keys.contains(input) && keys.original(for: input)?.canRetry(at: start + .seconds(82_800)) == false)
    #expect(try keys.attempt(for: later, now: start + .seconds(82_800)).id == laterKey)
}

@MainActor
@Test func extensionKeepsTheKeyAfterLosingAccessToTheReceipt() async throws {
    let store = Memory(credential().shared)
    let transport = Fixture { _ in
        store.clear()
        return json(autoBody, status: 201)
    }
    let reader = LinkClient(profile: try PublicClient(metadata), role: .extensionReader,
                            store: store, transport: transport)
    let form = CreationForm(try CreateLink(destination: "https://site.test/path?private"))
    await form.submit(using: reader)
    #expect(form.error == .signIn && form.retrying && form.result == nil)
    store.save(credential().shared)
    await form.submit(using: reader)
    let keys = await transport.requests.compactMap { $0.value(forHTTPHeaderField: "Idempotency-Key") }
    #expect(keys.count == 2 && Set(keys).count == 1)
}

@MainActor
@Test func slugConflictPreservesDestinationUndo() async throws {
    let rejection = Fixture { _ in json("{}", status: 409) }
    let client = LinkClient(profile: try PublicClient(metadata), role: .app,
                            store: Memory(credential()), transport: rejection)
    let form = CreationForm()
    let original = "https://site.test/path?q=%2f#part"
    form.destination = original
    form.slug = "example"
    form.editDestination(.removeQuery)
    await form.submit(using: client)
    #expect(form.error == .conflict && !form.hasUnconfirmed)
    #expect(form.destination == "https://site.test/path#part")
    #expect(form.canUndoDestinationEdit)
    form.undoDestinationEdit()
    #expect(form.destination == original && form.slug == "example")
}

@MainActor
@Test func theFormKeepsAnUnconfirmedAttemptAcrossEditsAndRejections() async throws {
    let profile = try PublicClient(metadata)
    let transport = Fixture { _ in throw LinkError.unavailable }
    let client = LinkClient(profile: profile, role: .app, store: Memory(credential()), transport: transport)
    let input = try CreateLink(destination: "https://site.test/path?private", slug: "example", title: "名前")
    let form = CreationForm(input)
    await form.submit(using: client)
    #expect(form.retrying && form.error == .uncertain && form.result == nil)
    form.title = "別の名前"
    #expect(form.hasUnconfirmed && !form.retrying)
    let rejection = Fixture { _ in json("{}", status: 409) }
    let denied = LinkClient(profile: profile, role: .app, store: Memory(credential()), transport: rejection)
    await form.submit(using: denied)
    #expect(form.error == .conflict && !form.retrying)
    form.restoreUnconfirmed()
    #expect(form.input == input && form.retrying)
    await form.submit(using: denied)
    #expect(form.error == .conflict && form.retrying)
    let success = Fixture { _ in json(body, status: 201) }
    let available = LinkClient(profile: profile, role: .app, store: Memory(credential()), transport: success)
    await form.submit(using: available)
    await form.submit(using: available)
    #expect(!form.hasUnconfirmed && form.result?.shortURL.absoluteString == "https://short.test/example")
    let requests = await transport.requests + rejection.requests + success.requests
    let keys = requests.compactMap { $0.value(forHTTPHeaderField: "Idempotency-Key") }
    try #require(keys.count == 4)
    #expect(keys[0] != keys[1])
    #expect(keys[0] == keys[2] && keys[2] == keys[3])
    #expect(requests[0].httpBody == requests[3].httpBody)
}

@MainActor
@Test func earlierUnconfirmedInputsCanBeRecoveredWithoutReplacingADraft() async throws {
    let profile = try PublicClient(metadata)
    let missing = Fixture { _ in throw LinkError.unavailable }
    let client = LinkClient(profile: profile, role: .app, store: Memory(credential()), transport: missing)
    let first = try CreateLink(destination: "https://site.test/path?private", title: "配布")
    let second = try CreateLink(destination: first.destinationUrl, title: "配布2")
    let form = CreationForm(first)
    await form.submit(using: client)
    form.title = try #require(second.title)
    await form.submit(using: client)
    #expect(form.unconfirmedInputs == [second, first] && form.retrying)
    form.destination = "https://"
    form.slug = "_incomplete"
    form.title = "  入力中 "
    form.restoreUnconfirmed(try CreateLink(destination: "https://site.test/unrelated"))
    #expect(!form.hasDraft && form.destination == "https://")
    form.restoreUnconfirmed(first)
    #expect(form.input == first && form.retrying && form.hasDraft)
    form.restoreUnconfirmed(second)
    #expect(form.input == second && form.retrying && form.hasDraft)
    form.resumeDraft()
    #expect(form.input == nil && !form.hasDraft)
    #expect(form.destination == "https://" && form.title == "  入力中 " && form.slug == "_incomplete")
    form.restoreUnconfirmed(first)
    #expect(await missing.requests.count == 2)
    let gate = Gate()
    let reply = Fixture { _ in await gate.suspend(); return json(autoBody, status: 201) }
    let available = LinkClient(profile: profile, role: .app, store: Memory(credential()), transport: reply)
    let recovery = Task { await form.submit(using: available) }
    await gate.wait()
    form.restoreUnconfirmed(second)
    form.resumeDraft()
    #expect(form.sending && form.input == first && form.hasDraft && form.unconfirmedInputs.isEmpty)
    await gate.finish()
    await recovery.value
    #expect(form.result?.shortURL.absoluteString == "https://short.test/demo01")
    #expect(form.sentTitle == "配布" && form.title == "  入力中 " && form.result?.title == "")
    #expect(form.unconfirmedInputs == [second] && form.hasDraft)
    form.restoreUnconfirmed(first)
    #expect(form.result != nil)
    form.restoreUnconfirmed()
    #expect(form.input == second && form.hasDraft && form.result == nil)
    #expect(form.sentTitle == nil)
    await form.submit(using: client)
    #expect(form.unconfirmedInputs == [second] && form.error == .uncertain)
    form.resumeDraft()
    #expect(form.destination == "https://" && form.title == "  入力中 " && form.slug == "_incomplete")
    let attempts = await missing.requests
    let replay = try #require(await reply.requests.first)
    let keys = attempts.compactMap { $0.value(forHTTPHeaderField: "Idempotency-Key") }
    try #require(keys.count == 3)
    #expect(keys[0] != keys[1] && keys[1] == keys[2])
    #expect(replay.value(forHTTPHeaderField: "Idempotency-Key") == keys[0])
    #expect(attempts[0].httpBody == replay.httpBody && attempts[1].httpBody == attempts[2].httpBody)
}

@MainActor
@Test func aConfirmedSecondCreationLeavesTheFirstAvailableForReview() async throws {
    let profile = try PublicClient(metadata)
    let missing = Fixture { _ in throw LinkError.unavailable }
    let reader = LinkClient(profile: profile, role: .extensionReader,
                            store: Memory(credential().shared), transport: missing)
    let first = try CreateLink(destination: "https://site.test/path?private", title: "名前なし")
    let form = CreationForm(first)
    await form.submit(using: reader)
    form.title = ""
    form.slug = "example"
    let accepted = Fixture { _ in json(body, status: 201) }
    let connected = LinkClient(profile: profile, role: .extensionReader,
                               store: Memory(credential().shared), transport: accepted)
    await form.submit(using: connected)
    #expect(form.result?.shortURL.absoluteString == "https://short.test/example")
    #expect(form.sentTitle == nil)
    #expect(form.unconfirmedInputs == [first] && !form.retrying)
    form.restoreUnconfirmed()
    #expect(form.retryReview == first && !form.hasDraft && form.result == nil)
    form.resumeDraft()
    #expect(form.input == first && form.retryReview == nil && form.retrying)
    await form.submit(using: reader)
    let writes = await missing.requests
    try #require(writes.count == 2)
    let key = try #require(writes[0].value(forHTTPHeaderField: "Idempotency-Key"))
    #expect(writes[1].value(forHTTPHeaderField: "Idempotency-Key") == key)
    #expect(writes[0].httpBody == writes[1].httpBody)
    let second = try #require(await accepted.requests.first?.value(forHTTPHeaderField: "Idempotency-Key"))
    #expect(second != key)
}

@MainActor
@Test func aPendingSubmissionCannotBeRepeatedOrCleared() async throws {
    let gate = Gate()
    let transport = Fixture { _ in await gate.suspend(); return json(autoBody, status: 201) }
    let client = LinkClient(profile: try PublicClient(metadata), role: .app,
                            store: Memory(credential()), transport: transport)
    let input = try CreateLink(destination: "https://site.test/path?private", title: "  会場案内  ")
    let form = CreationForm(input)
    let first = Task { await form.submit(using: client) }
    await gate.wait()
    await form.submit(using: client)
    form.another()
    #expect(form.input == input && form.sending)
    // An edit notification can arrive after the request has already left the form.
    form.title = "後から届いた入力"
    #expect(form.sentTitle == nil)
    await gate.finish()
    await first.value
    #expect(await transport.requests.count == 1)
    #expect(form.result != nil && !form.sending && !form.hasUnconfirmed)
    #expect(form.sentTitle == "会場案内")
    form.another()
    #expect(form.input == nil && form.result == nil && form.sentTitle == nil)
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
        "https://192.0.2.1/example", "https://short.0test/example", "https://short.xn--bad/example",
        "https://SHORT.test/example", "https://short.test/EXAMPLE", " https://short.test/example ",
    ] {
        let row = try json(body.replacingOccurrences(of: "https://short.test/example", with: value)).decode(LinkResponse.self)
        #expect(throws: LinkError.invalid) { try ShortLink(row) }
    }
}

private let nativeMetadata = [
    "authMode":"native-provider", "issuerHost":"mcp-dev.link.shoug.org", "clientID":"synthetic-ios",
    "resourcePath":"/api/v1", "authorizationPath":"/authorize",
    "tokenPath":"/oauth/token", "revocationPath":"/oauth/token",
]
private let nativeGrant = #"{"access_token":"synthetic:grant:access","refresh_token":"synthetic:grant:refresh","token_type":"Bearer","expires_in":900,"scope":"native:read native:create offline_access"}"#

@Test func nativeProviderPinnedProfileAndGrant() async throws {
    let phone = try PublicClient(nativeMetadata)
    #expect(phone.resource == "https://mcp-dev.link.shoug.org/api/v1")
    #expect(phone.apiBase.absoluteString == phone.resource)
    #expect(phone.revocation == phone.token)
    #expect(phone.account != (try PublicClient(metadata)).account)
    #expect(throws: LinkError.unconfigured) { try PublicClient(nativeMetadata, application: .macOS) }
    for (key, value) in [
        ("issuerHost", "example.test"), ("resourcePath", "/mcp"), ("authMode","other"),
        ("authorizationPath","/other"), ("tokenPath","/other"), ("revocationPath",""),
    ] {
        var changed = nativeMetadata
        changed[key] = value
        #expect(throws: LinkError.unconfigured) { try PublicClient(changed) }
    }
    let flow = try Authorization(client: phone)
    let values = URLComponents(url: flow.url, resolvingAgainstBaseURL: false)!.queryItems!
    let params = Dictionary(uniqueKeysWithValues: values.map { ($0.name, $0.value ?? "") })
    #expect(params["resource"] == phone.resource)
    #expect(params["scope"] == "native:read native:create offline_access")
    #expect(params["redirect_uri"] == PublicClient.redirect)
    #expect(params["code_challenge_method"] == "S256")
    let current = Credentials(access: "synthetic:grant:access", refresh: nil, expires: .distantFuture)
    #expect(current.valid(for: phone) && !current.valid)
    #expect(!Credentials(access: "not \r\n valid", refresh: nil, expires: .distantFuture).valid(for: phone))
    for invalid in [
        nativeGrant.replacingOccurrences(of: "native:create", with: "mcp:create"),
        nativeGrant.replacingOccurrences(of: " native:create", with: ""),
        nativeGrant.replacingOccurrences(of: #","scope":"native:read native:create offline_access""#, with: ""),
        nativeGrant.replacingOccurrences(of: #""scope":"#, with: #""resource":"https://wrong.test/api/v1","scope":"#),
    ] {
        let oauth = OAuth(client: phone, transport: Fixture { _ in json(invalid) })
        await #expect(throws: LinkError.authentication) {
            try await oauth.exchange(["grant_type":"authorization_code","code":"synthetic"])
        }
    }
}

@MainActor
@Test func nativeProviderSessionCreateReadAndUnavailableSharePreserveReceipt() async throws {
    let phone = try PublicClient(nativeMetadata)
    let store = Memory()
    let transport = Fixture { req in
        #expect(req.url?.host == "mcp-dev.link.shoug.org")
        #expect(!req.httpShouldHandleCookies)
        let path = req.url!.path
        if path == "/oauth/token" {
            #expect(req.value(forHTTPHeaderField: "Authorization") == nil)
            if fields(req)["token"] != nil { return json("{}") }
            #expect(fields(req)["resource"] == phone.resource)
            return json(nativeGrant)
        }
        #expect(req.value(forHTTPHeaderField: "Authorization") == "Bearer synthetic:grant:access")
        if path == "/api/v1/session" { return json(#"{"ok":true}"#) }
        if path == "/api/v1/links" && req.httpMethod == "POST" {
            #expect(req.value(forHTTPHeaderField: "Idempotency-Key") != nil)
            return json(autoBody, status: 201)
        }
        if path == "/api/v1/links/\(id)" { return json(autoBody) }
        #expect(path == "/api/v1/links" && req.httpMethod == "GET")
        return json(#"{"items":["# + listBody + #"],"nextCursor":"opaque"}"#)
    }
    let client = LinkClient(profile: phone, role: .app, store: store, transport: transport)
    try await client.signIn { url in
        let fields = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!
        let state = fields.first { $0.name == "state" }!.value!
        return URL(string: PublicClient.redirect + "?code=synthetic&state=" + state)!
    }
    #expect(try await client.connection() == .connected)
    try await client.confirmConnection()
    let shared = try #require(store.read()).shared
    #expect(shared.refresh == nil)
    let mirror = Memory(shared)
    let reader = LinkClient(profile: phone, role: .extensionReader, store: mirror, transport: transport)
    #expect(try await reader.connection() == .connected)
    let form = CreationForm(try CreateLink(destination: "https://site.test/path?private"))
    await form.submit(using: reader)
    let receipt = try #require(form.result)
    #expect(receipt.shortURL.absoluteString == "https://short.test/demo01")
    #expect(try await client.get(id: id) == receipt)
    #expect(try await client.list().links.first?.shortURL == receipt.shortURL)
    #expect(try await client.signOut())

    let reject = Fixture { _ in json("{}", status: 401) }
    let rejectedReader = LinkClient(profile: phone, role: .extensionReader, store: mirror, transport: reject)
    let retry = CreationForm(try CreateLink(destination: "https://site.test/path?private"))
    #expect(try await rejectedReader.connection() == .connected)
    await retry.submit(using: rejectedReader)
    #expect(retry.error == .serverAuthentication && retry.retrying && retry.result == nil)
    await retry.submit(using: rejectedReader)
    let attempts = await reject.requests
    #expect(attempts.count == 2 && attempts.allSatisfy { $0.url?.path == "/api/v1/links" })
    #expect(Set(attempts.compactMap { $0.value(forHTTPHeaderField: "Idempotency-Key") }).count == 1)
    #expect(mirror.read() == shared)
}

@Test func nativeProviderRejectsLocalConnectionWithoutServerApproval() async throws {
    let phone = try PublicClient(nativeMetadata)
    let credential = Credentials(access: "sample:access", refresh: "sample:refresh", expires: .distantFuture)
    let transport = Fixture { _ in json(#"{"ok":false}"#) }
    let client = LinkClient(profile: phone, role: .app, store: Memory(credential), transport: transport)
    #expect(try await client.connection() == .connected)
    await #expect(throws: LinkError.serverAuthentication) { try await client.confirmConnection() }
    #expect(await transport.requests.count == 1)
}

@Test func nativeBrowserReturnStagesDoNotExchangeUnverifiedCallback() async throws {
    let profile = try PublicClient(nativeMetadata)
    let transport = Fixture { _ in json("{}", status: 400) }
    let store = Memory()
    let client = LinkClient(profile: profile, role: .app, store: store, transport: transport)
    // Do not turn a browser cancellation/start failure into a state mismatch.
    await #expect(throws: LinkError.browserCallback) {
        try await client.signIn { _ in throw LinkError.callback }
    }
    // A callback supplied by the browser is still not trusted until validated.
    await #expect(throws: LinkError.callbackRejected) {
        try await client.signIn { _ in URL(string: PublicClient.redirect + "?state=not-the-state&code=synthetic")! }
    }
    #expect(await transport.requests.isEmpty && store.read() == nil)
    // Authorization callback validated, but the token server rejected exchange.
    await #expect(throws: LinkError.authentication) {
        try await client.signIn { url in
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!
            let state = items.first { $0.name == "state" }!.value!
            return URL(string: PublicClient.redirect + "?state=" + state + "&code=synthetic")!
        }
    }
    #expect(await transport.requests.count == 1 && store.read() == nil)
}

@Test func nativeForegroundRefreshesNearExpiryBeforeShareWithoutRepeatedLogin() async throws {
    let profile = try PublicClient(nativeMetadata)
    let nearlyExpired = Credentials(access: "sample:old:token", refresh: "sample:granted:refresh",
                                    expires: Date().addingTimeInterval(30))
    let store = Memory(nearlyExpired)
    let transport = Fixture { request in
        #expect(request.url == profile.token)
        let params = fields(request)
        #expect(params["grant_type"] == "refresh_token")
        #expect(params["refresh_token"] == nearlyExpired.refresh)
        #expect(params["resource"] == profile.resource)
        return json(nativeGrant)
    }
    let app = LinkClient(profile: profile, role: .app, store: store, transport: transport)
    #expect(try await app.prepareForForeground() == .connected)
    #expect(store.read()?.access == "synthetic:grant:access")
    #expect(store.read()?.shared.refresh == nil)
    #expect(try await app.prepareForForeground() == .connected)
    #expect(await transport.requests.count == 1)
    let extensionStore = Memory(try #require(store.read()).shared)
    let reader = LinkClient(profile: profile, role: .extensionReader, store: extensionStore, transport: transport)
    await #expect(throws: LinkError.signIn) { try await reader.prepareForForeground() }
    #expect(await transport.requests.count == 1)
    #expect(extensionStore.read()?.refresh == nil)
}

@Test func productionProviderStaysSeparateFromStageAndLegacyClients() async throws {
    let stage = try PublicClient(nativeMetadata)
    var prodSettings = nativeMetadata
    prodSettings["authMode"] = "native-provider-production"
    prodSettings["issuerHost"] = "mcp.link.shoug.org"
    let prod = try PublicClient(prodSettings)
    #expect(prod.resource == "https://mcp.link.shoug.org/api/v1")
    #expect(prod.apiBase.absoluteString == prod.resource)
    #expect(prod.issuer == "https://mcp.link.shoug.org")
    #expect(prod.managementURL.absoluteString == "https://link.shoug.org")
    #expect(stage.managementURL.absoluteString == "https://link-dev.shoug.org")
    #expect(prod.account != stage.account && prod.callback == stage.callback)
    #expect(throws: LinkError.unconfigured) { try PublicClient(prodSettings, application: .macOS) }
    var crossed = prodSettings
    crossed["issuerHost"] = "mcp-dev.link.shoug.org"
    #expect(throws: LinkError.unconfigured) { try PublicClient(crossed) }
    crossed = nativeMetadata
    crossed["issuerHost"] = "mcp.link.shoug.org"
    #expect(throws: LinkError.unconfigured) { try PublicClient(crossed) }
    let flow = try Authorization(client: prod)
    let params = URLComponents(url: flow.url, resolvingAgainstBaseURL: false)!.queryItems!
    #expect(params.first { $0.name == "resource" }?.value == prod.resource)
    #expect(params.first { $0.name == "scope" }?.value == "native:read native:create offline_access")
    let staleStageCallback = URL(string: prod.callback+"?state="+flow.state+"&code=synthetic&iss=https%3A%2F%2Fmcp-dev.link.shoug.org")!
    #expect(throws: LinkError.callback) { try flow.exchange(staleStageCallback) }

    let valid = Credentials(access:"sample:prod:token",refresh:"sample:prod:refresh",expires:.distantFuture)
    let transport = Fixture { request in
        #expect(request.url?.absoluteString == "https://mcp.link.shoug.org/api/v1/session")
        return json(#"{"ok":true}"#)
    }
    let client = LinkClient(profile:prod,role:.app,store:Memory(valid),transport:transport)
    #expect(client.isProduction && client.managementURL.absoluteString == "https://link.shoug.org")
    try await client.confirmConnection()
    #expect(await transport.requests.count == 1)
}

@Test func nativeRefreshDistinguishesTemporaryFailureFromRejectedGrant() async throws {
    let profile = try PublicClient(nativeMetadata)
    let prior = Credentials(access: "sample:old:token", refresh: "sample:granted:refresh",
                            expires: Date().addingTimeInterval(-30))
    for (status, expected) in [(503, LinkError.unavailable), (429, LinkError.limited), (400, LinkError.authentication)] {
        let store = Memory(prior)
        let transport = Fixture { _ in json("{}", status: status) }
        let client = LinkClient(profile: profile, role: .app, store: store, transport: transport)
        await #expect(throws: expected) { try await client.prepareForForeground() }
        #expect(store.read() == prior)
        #expect(await transport.requests.count == 1)
    }
    let store = Memory(prior)
    let network = Fixture { _ in throw LinkError.unavailable }
    let client = LinkClient(profile: profile, role: .app, store: store, transport: network)
    await #expect(throws: LinkError.unavailable) { try await client.prepareForForeground() }
    #expect(store.read() == prior)
    #expect(await network.requests.count == 1)
}
