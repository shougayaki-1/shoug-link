import Foundation

public enum Connection: Sendable { case signedOut, connected, expired }

/// One actor per app. The extension can read only an existing, unexpired access token.
public actor LinkClient {
    public nonisolated let isProduction: Bool
    public nonisolated let automaticSessionRefresh: Bool
    public nonisolated let managementURL: URL
    private let oauth: OAuth
    private let store: any CredentialStore
    private let role: ClientRole
    private var generation = UUID()
    private var authorizing = false
    private var renewing: Task<Credentials, Error>?

    public init(profile: PublicClient, role: ClientRole, store: any CredentialStore,
                transport: any HTTPTransport = PrivateHTTP()) {
        isProduction = profile.production
        automaticSessionRefresh = profile.nativeProvider
        managementURL = profile.managementURL
        oauth = OAuth(client: profile, transport: transport)
        self.store = store
        self.role = role
    }

    public func connection() throws -> Connection {
        guard let value = try store.read() else { return .signedOut }
        guard value.valid(for: oauth.client) else { throw LinkError.storage }
        return value.expires.timeIntervalSinceNow > 5 ? .connected : .expired
    }

    public func signIn(using open: @MainActor @Sendable (URL) async throws -> URL) async throws {
        guard role == .app else { throw LinkError.signIn }
        guard !authorizing, try store.read() == nil else { throw LinkError.busy }
        let epoch = generation
        authorizing = true
        defer { authorizing = false }
        let flow = try Authorization(client: oauth.client)
        let callback: URL
        do { callback = try await open(flow.url) }
        catch { throw oauth.client.nativeProvider ? LinkError.browserCallback : LinkError.callback }
        guard epoch == generation else { throw LinkError.signIn }
        let grant: [String: String]
        do { grant = try flow.exchange(callback) }
        catch { throw oauth.client.nativeProvider ? LinkError.callbackRejected : LinkError.callback }
        let credentials = try await oauth.exchange(grant)
        guard epoch == generation, try store.read() == nil else { throw LinkError.signIn }
        try store.save(credentials)
        generation = UUID()
    }

    /// True only when there was nothing to revoke or all revocations were acknowledged.
    public func signOut() async throws -> Bool {
        guard role == .app else { throw LinkError.signIn }
        generation = UUID()
        renewing?.cancel()
        renewing = nil
        let previous: Credentials?
        do { previous = try store.read() }
        catch { try store.clear(); return false }
        try store.clear()
        guard let previous else { return true }
        return await oauth.revoke(previous)
    }

    /// When the owner opens the app, refresh just before the short bearer expires.
    /// No refresh credential or refresh request is available to the extension.
    public func prepareForForeground() async throws -> Connection {
        guard role == .app else { throw LinkError.signIn }
        let local = try connection()
        guard oauth.client.nativeProvider, local != .signedOut,
              let current = try store.read(), current.valid(for: oauth.client),
              current.expires.timeIntervalSinceNow <= 60, current.refresh != nil else { return local }
        _ = try await renew(current, generation)
        return try connection()
    }

    public func restoreConnection() async throws {
        guard let current = try store.read(), current.valid(for: oauth.client) else { throw LinkError.signIn }
        if current.expires.timeIntervalSinceNow <= 5 {
            _ = try await renew(current, generation)
        }
    }

    private func renew(_ previous: Credentials, _ epoch: UUID) async throws -> Credentials {
        guard role == .app, epoch == generation, let current = try store.read(), current.valid(for: oauth.client) else {
            throw LinkError.signIn
        }
        if previous != current {
            guard current.expires.timeIntervalSinceNow > 5 else { throw LinkError.signIn }
            return current
        }
        if let renewing { return try await renewing.value }
        guard let refresh = current.refresh else { throw LinkError.signIn }
        let task = Task {
            defer { if epoch == generation { renewing = nil } }
            let result = try await oauth.exchange(["grant_type":"refresh_token","refresh_token":refresh])
            guard epoch == generation, try store.read() == current else { throw LinkError.signIn }
            try store.save(result)
            return result
        }
        renewing = task
        return try await task.value
    }

    private func send(_ input: URLRequest, created: Bool = false) async throws -> Reply {
        let epoch = generation
        guard var credential = try store.read(), credential.valid(for: oauth.client) else { throw LinkError.signIn }
        var rotated = false
        if credential.expires.timeIntervalSinceNow <= 5 || renewing != nil {
            credential = try await renew(credential, epoch)
            rotated = true
        }
        while true {
            guard epoch == generation, credential.expires > Date() else { throw LinkError.signIn }
            var req = input
            req.setValue("Bearer " + credential.access, forHTTPHeaderField: "Authorization")
            let reply: Reply
            do { reply = try await oauth.transport.send(req, limit: 1_048_576) }
            catch { throw created ? LinkError.uncertain : LinkError.unavailable }
            guard epoch == generation, let latest = try store.read(),
                  role == .app || latest == credential else { throw LinkError.signIn }
            if reply.status == 401 && !rotated {
                if oauth.client.nativeProvider && role == .extensionReader {
                    throw LinkError.serverAuthentication
                }
                credential = try await renew(credential, epoch)
                rotated = true
                continue
            }
            if reply.status == (created ? 201 : 200) { return reply }
            switch reply.status {
            case 400, 413, 422: throw LinkError.input
            case 401: throw oauth.client.nativeProvider ? LinkError.serverAuthentication : LinkError.signIn
            case 403: throw LinkError.refused
            case 409: throw LinkError.conflict
            case 429: throw LinkError.limited
            default: throw created ? LinkError.uncertain : LinkError.unavailable
            }
        }
    }

    private var endpoint: URL { oauth.client.apiBase.appending(path: "links") }

    /// A locally readable token is not proof that the native API accepts it.
    /// Called by the containing app, never by the share extension.
    public func confirmConnection() async throws {
        guard role == .app else { throw LinkError.signIn }
        guard oauth.client.nativeProvider else { return }
        struct Session: Decodable { let ok: Bool }
        let reply = try await send(request(oauth.client.apiBase.appending(path: "session")))
        guard try reply.decode(Session.self).ok else { throw LinkError.serverAuthentication }
    }

    private func single(_ reply: Reply, createdFor input: CreateLink? = nil) throws -> ShortLink {
        let row = try reply.decode(LinkResponse.self)
        guard reply.etag == row.expectedETag else { throw LinkError.invalid }
        if let input {
            let expectedSlug = input.slug.map { row.slug == $0 } ?? row.slug.matches("[a-z0-9]{6}")
            guard row.revision == 1, expectedSlug, row.folderId == nil, row.tagIds?.isEmpty != false,
                  row.usageLimit == nil, row.passwordProtected == nil,
                  input.matchesDestination(row.destinationUrl) else { throw LinkError.invalid }
        }
        return try ShortLink(row)
    }

    public func create(_ input: CreateLink, key: UUID) async throws -> ShortLink {
        var req = request(endpoint)
        req.httpMethod = "POST"
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        req.httpBody = try encoder.encode(input)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(key.uuidString.lowercased(), forHTTPHeaderField: "Idempotency-Key")
        let response = try await send(req, created: true)
        do { return try single(response, createdFor: input) }
        catch { throw LinkError.uncertain }
    }

    public func get(id: String) async throws -> ShortLink {
        guard id.linkID else { throw LinkError.input }
        let result = try single(await send(request(endpoint.appending(path: id))))
        guard result.id == id else { throw LinkError.invalid }
        return result
    }

    /// Keep the entire trimmed query, including a destination that resembles a short URL.
    public func list(query: String = "", cursor: String? = nil, favorites: Bool = false) async throws -> LinkPage {
        let term = query.trimmed
        guard LinkSearch.acceptsText(term) else { throw LinkError.input }
        var params = ["limit":"20", "status":"active"]
        if !term.isEmpty { params["q"] = term }
        if favorites { params["favorite"] = "true" }
        if let cursor {
            guard (1...140).contains(cursor.utf8.count) else { throw LinkError.input }
            params["cursor"] = cursor
        }
        guard let url = URL(string: endpoint.absoluteString + "?" + (try encodeFields(params))) else {
            throw LinkError.input
        }
        let reply = try await send(request(url))
        let page = try reply.decode(ListResponse.self)
        guard page.items.count <= 20, Set(page.items.map(\.link.id)).count == page.items.count,
              !favorites || page.items.allSatisfy({ $0.isFavorite == true }) else {
            throw LinkError.invalid
        }
        if let next = page.nextCursor {
            guard !page.items.isEmpty, (1...140).contains(next.utf8.count) else { throw LinkError.invalid }
            guard next != cursor else { throw LinkError.repeatedCursor }
        }
        return LinkPage(links: page.items.map(\.link), nextCursor: page.nextCursor)
    }
}
