// HTTP for real: `HTTPTransport` over the system's URL loading. Everything
// about what is asked and what an answer means is in `APIClient`; this only
// carries a request there and an answer back.
import DielysCore
import Foundation

#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

public struct URLSessionTransport: HTTPTransport {
    private let baseURL: String
    private let session: URLSession

    /// - Parameter baseURL: the server, with no path: `https://api.example.com`.
    public init(baseURL: URL, session: URLSession = URLSessionTransport.makeSession()) {
        var base = baseURL.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        self.baseURL = base
        self.session = session
    }

    /// Nothing is kept on disk by the loader: no cache of answers that hold a
    /// person's lists, and no cookies, which this API does not use.
    public static func makeSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 30
        return URLSession(configuration: configuration)
    }

    public func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        guard let url = URL(string: baseURL + request.path) else { throw URLError(.badURL) }
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = request.method
        for (name, value) in request.headers {
            urlRequest.setValue(value, forHTTPHeaderField: name)
        }
        urlRequest.httpBody = request.body

        let (data, response) = try await session.data(for: urlRequest)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return HTTPResponse(status: http.statusCode, body: data)
    }
}
