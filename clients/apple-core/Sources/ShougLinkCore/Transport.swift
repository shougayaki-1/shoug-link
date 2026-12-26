import Foundation

public struct Reply: Sendable {
    public let status: Int
    public let contentType: String
    public let data: Data
    public let etag: String?

    public init(status: Int, contentType: String, data: Data, etag: String? = nil) {
        self.status = status
        self.contentType = contentType
        self.data = data
        self.etag = etag
    }

    func decode<T: Decodable>(_ type: T.Type) throws -> T {
        guard contentType.split(separator: ";").first?.trimmingCharacters(in: .whitespaces).lowercased() == "application/json",
              let result = try? JSONDecoder().decode(type, from: data) else { throw LinkError.invalid }
        return result
    }
}

public protocol HTTPTransport: Sendable {
    func send(_ request: URLRequest, limit: Int) async throws -> Reply
}

final class RejectRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}

public struct PrivateHTTP: HTTPTransport {
    private let session: URLSession

    public init() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.urlCredentialStorage = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 15
        configuration.timeoutIntervalForResource = 25
        self.session = URLSession(configuration: configuration)
    }

    public func send(_ request: URLRequest, limit: Int) async throws -> Reply {
        guard limit > 0, let url = request.url, url.scheme == "https", url.user == nil, url.password == nil else {
            throw LinkError.invalid
        }
        do {
            let (bytes, response) = try await session.bytes(for: request, delegate: RejectRedirects())
            guard let response = response as? HTTPURLResponse, response.url == url else { throw LinkError.invalid }
            var data = Data()
            if response.expectedContentLength > limit { bytes.task.cancel(); throw LinkError.invalid }
            for try await byte in bytes {
                guard data.count < limit else { bytes.task.cancel(); throw LinkError.invalid }
                data.append(byte)
            }
            return Reply(status: response.statusCode,
                         contentType: response.value(forHTTPHeaderField: "Content-Type") ?? "",
                         data: data, etag: response.value(forHTTPHeaderField: "ETag"))
        } catch let error as LinkError { throw error }
        catch { throw LinkError.unavailable }
    }
}

func request(_ url: URL) -> URLRequest {
    var result = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
    result.httpShouldHandleCookies = false
    result.setValue("application/json", forHTTPHeaderField: "Accept")
    result.setValue("no-store", forHTTPHeaderField: "Cache-Control")
    return result
}

func encodeFields(_ fields: [String: String]) throws -> String {
    let alphabet = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
    return try fields.keys.sorted().map { key in
        guard let value = fields[key]?.addingPercentEncoding(withAllowedCharacters: alphabet) else { throw LinkError.input }
        return key + "=" + value
    }.joined(separator: "&")
}
