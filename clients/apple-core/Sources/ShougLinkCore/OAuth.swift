import CryptoKit
import Foundation
import Security

public struct PublicClient: Sendable {
    public enum Application: Sendable { case iOS, macOS }
    public static let origin = URL(string: "https://link-dev.shoug.org")!
    private static let nativeProviderOrigin = URL(string: "https://mcp-dev.link.shoug.org")!
    private static let nativeProductionOrigin = URL(string: "https://mcp.link.shoug.org")!
    private static let productionManager = URL(string: "https://link.shoug.org")!
    private static let nativeScopes = ["native:read", "native:create", "offline_access"]
    public static let scheme = "org.shoug.link.staging"
    public static let redirect = scheme + ":/oauth/callback"
    public static let macScheme = "org.shoug.link.macos.staging"
    let application: Application
    var callbackScheme: String { application == .iOS ? Self.scheme : Self.macScheme }
    var callback: String { callbackScheme + ":/oauth/callback" }
    let issuer: String
    let resource: String
    let nativeProvider: Bool
    let production: Bool
    let managementURL: URL
    let apiBase: URL
    var scopes: [String] { nativeProvider ? Self.nativeScopes : [] }
    let clientID: String
    let authorization: URL
    let token: URL
    let revocation: URL?

    /// Non-secret, deployment-owned settings. No destination-derived discovery.
    public init(_ metadata: [String: String], application: Application = .iOS) throws {
        let keys: Set<String> = ["authMode", "issuerHost", "clientID", "resourcePath", "authorizationPath", "tokenPath", "revocationPath"]
        let mode = metadata["authMode"] ?? ""
        let production = mode == "native-provider-production"
        let native = mode == "native-provider" || production
        let providerOrigin = production ? Self.nativeProductionOrigin : Self.nativeProviderOrigin
        guard Set(metadata.keys).isSubset(of: keys), mode.isEmpty || native,
              let host = metadata["issuerHost"],
              let client = metadata["clientID"], client.matches("[A-Za-z0-9._~-]{1,512}"),
              let path = metadata["resourcePath"], ["","/api/v1"].contains(path) else { throw LinkError.unconfigured }
        if native {
            guard application == .iOS, host == providerOrigin.host, path == "/api/v1",
                  metadata["authorizationPath"] == "/authorize",
                  metadata["tokenPath"] == "/oauth/token",
                  metadata["revocationPath"] == "/oauth/token" else { throw LinkError.unconfigured }
        } else {
            guard host.matches(#"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com"#) else {
                throw LinkError.unconfigured
            }
        }
        let issuer = "https://" + host
        func endpoint(_ key: String) throws -> URL {
            guard let value = metadata[key], value.matches("/[A-Za-z0-9/_-]{1,512}"),
                  !value.contains("//"), let url = URL(string: issuer + value), url.host == host else {
                throw LinkError.unconfigured
            }
            return url
        }
        let auth = try endpoint("authorizationPath")
        let token = try endpoint("tokenPath")
        let revoke = (metadata["revocationPath"] ?? "").isEmpty ? nil : try endpoint("revocationPath")
        guard auth != token, auth != revoke, native || token != revoke else { throw LinkError.unconfigured }
        self.application = application
        self.issuer = issuer
        self.clientID = client
        self.nativeProvider = native
        self.production = production
        self.managementURL = production ? Self.productionManager : Self.origin
        self.apiBase = (native ? providerOrigin : Self.origin).appending(path: "api/v1")
        self.resource = (native ? providerOrigin : Self.origin).absoluteString + path
        self.authorization = auth
        self.token = token
        self.revocation = revoke
    }

    public var account: String {
        let scope = ([issuer, clientID, resource, callback, token.absoluteString] + scopes).joined(separator: "\n")
        return Data(SHA256.hash(data: Data(scope.utf8))).base64URL
    }
}

private extension Data {
    var base64URL: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

struct Authorization {
    let verifier: String
    let state: String
    let url: URL
    private let issuer: String
    private let redirect: String

    init(client: PublicClient) throws {
        func random() throws -> String {
            var bytes = [UInt8](repeating: 0, count: 32)
            guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
                throw LinkError.authentication
            }
            return Data(bytes).base64URL
        }
        var verifier: String
        var challenge: String
        repeat {
            verifier = try random()
            challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
        } while challenge.hasPrefix("-") || challenge.hasPrefix("_")
        let state = try random()
        var parameters = [
            "client_id": client.clientID, "response_type": "code", "resource": client.resource,
            "redirect_uri": client.callback, "code_challenge": challenge,
            "code_challenge_method": "S256", "state": state,
        ]
        if !client.scopes.isEmpty { parameters["scope"] = client.scopes.joined(separator: " ") }
        let query = try encodeFields(parameters)
        guard let url = URL(string: client.authorization.absoluteString + "?" + query) else { throw LinkError.authentication }
        self.issuer = client.issuer
        self.redirect = client.callback
        self.verifier = verifier
        self.state = state
        self.url = url
    }

    func exchange(_ callback: URL) throws -> [String: String] {
        guard callback.absoluteString.utf8.count <= 8192,
              callback.absoluteString.hasPrefix(redirect + "?"),
              let parts = URLComponents(url: callback, resolvingAgainstBaseURL: false),
              parts.fragment == nil, let fields = parts.queryItems else { throw LinkError.callback }
        let values = Dictionary(grouping: fields, by: \.name)
        func one(_ name: String) -> String? {
            guard let items = values[name], items.count == 1 else { return nil }
            return items[0].value
        }
        guard one("state") == state, values["error"] == nil,
              values["iss"] == nil || one("iss") == issuer,
              let code = one("code"), code.matches("[!-~]{1,4096}") else { throw LinkError.callback }
        return ["grant_type":"authorization_code","code":code,"redirect_uri":redirect,"code_verifier":verifier]
    }
}

public struct Credentials: Codable, Sendable, Equatable {
    let access: String
    let refresh: String?
    let expires: Date

    var valid: Bool {
        // Cloudflare Managed OAuth may include a literal "oauth:" in its opaque access token.
        access.utf8.count <= 8192 && access.matches("(?:oauth:)?[A-Za-z0-9._~+/-]+=*")
            && (refresh?.matches("[!-~]{1,8192}") ?? true)
    }
    func valid(for client: PublicClient) -> Bool {
        // The official OAuth Provider returns opaque bearer tokens with literal
        // colons. Admit this format only on its exact, pinned native resource.
        if !client.nativeProvider { return valid }
        return access.utf8.count <= 8192 && access.matches("[A-Za-z0-9._~+/:=-]+")
            && (refresh?.matches("[!-~]{1,8192}") ?? true)
    }
    var shared: Credentials { Credentials(access: access, refresh: nil, expires: expires) }
}

private struct Grant: Decodable {
    let access_token: String
    let refresh_token: String?
    let token_type: String
    let expires_in: Int
    let resource: String?
    let scope: String?
}

struct OAuth: Sendable {
    let client: PublicClient
    let transport: any HTTPTransport

    private func post(_ url: URL, _ fields: [String:String]) async throws -> Reply {
        var body = fields
        body["client_id"] = client.clientID
        var req = request(url)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data(try encodeFields(body).utf8)
        return try await transport.send(req, limit: 32768)
    }

    func exchange(_ fields: [String:String]) async throws -> Credentials {
        let start = Date()
        do {
            var body = fields
            body["resource"] = client.resource
            let reply = try await post(client.token, body)
            if reply.status == 429 { throw LinkError.limited }
            if (500...599).contains(reply.status) { throw LinkError.unavailable }
            guard reply.status == 200, reply.data.count <= 32768 else { throw LinkError.authentication }
            let value = try reply.decode(Grant.self)
            guard value.token_type.lowercased() == "bearer", (1...86400).contains(value.expires_in),
                  value.resource == nil || value.resource == client.resource else { throw LinkError.authentication }
            if client.nativeProvider {
                guard let scope = value.scope else { throw LinkError.authentication }
                let granted = scope.split(separator: " ").map(String.init)
                guard Set(granted) == Set(client.scopes), granted.count == client.scopes.count else {
                    throw LinkError.authentication
                }
            }
            let result = Credentials(access: value.access_token, refresh: value.refresh_token ?? fields["refresh_token"],
                                     expires: start.addingTimeInterval(TimeInterval(value.expires_in)))
            guard result.valid(for: client) else { throw LinkError.authentication }
            return result
        } catch let failure as LinkError where failure == .unavailable || failure == .limited {
            throw failure
        } catch { throw LinkError.authentication }
    }

    func revoke(_ current: Credentials) async -> Bool {
        guard let endpoint = client.revocation else { return false }
        var revoked = true
        for (hint, value) in [("refresh_token",current.refresh), ("access_token",current.access)] {
            guard let value else { continue }
            let response = try? await post(endpoint, ["token_type_hint":hint,"token":value])
            if response?.status != 200 { revoked = false }
        }
        return revoked
    }
}
