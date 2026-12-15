import Foundation

typealias ReplayPost = @MainActor (URLRequest) async throws -> Int

/// The platform and optional client key must never be forwarded to a redirect.
private final class RejectRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

@MainActor
private final class HTTPTransport {
    private let session: URLSession

    init(timeout: TimeInterval) {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = timeout
        configuration.timeoutIntervalForResource = timeout
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        session = URLSession(configuration: configuration, delegate: RejectRedirects(), delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    func post(_ request: URLRequest) async throws -> Int {
        let (bytes, response) = try await session.bytes(for: request)
        // Ingest has no response body the SDK needs to retain.
        bytes.task.cancel()
        return (response as? HTTPURLResponse)?.statusCode ?? 0
    }
}

@MainActor
final class Delivery {
    private final class Entry {
        let body: Data
        var attempts = 0
        init(_ body: Data) { self.body = body }
    }

    private let template: URLRequest
    private let options: ReplayOptions
    private let now: () -> TimeInterval
    private let post: ReplayPost
    private var queue: [Entry] = []
    private var queuedBytes = 0
    private var retryAt: TimeInterval = 0
    private var backoff: TimeInterval = 1
    private var worker: Task<Void, Never>?

    var count: Int { queue.count }

    init(
        baseURL: URL, clientKey: String?, platform: ReplayPlatform, options: ReplayOptions,
        now: @escaping () -> TimeInterval, post: ReplayPost?
    ) throws {
        guard var url = URLComponents(url: baseURL, resolvingAgainstBaseURL: true),
              url.scheme?.lowercased() == "https", url.host?.isEmpty == false,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil else {
            throw ReplayConfigurationError.invalidBaseURL
        }
        while url.percentEncodedPath.hasSuffix("/") { url.percentEncodedPath.removeLast() }
        url.percentEncodedPath += "/heatmap"
        guard let endpoint = url.url else { throw ReplayConfigurationError.invalidBaseURL }
        var request = URLRequest(url: endpoint, timeoutInterval: options.requestTimeout)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("ReplayKitClient/1", forHTTPHeaderField: "User-Agent")
        request.setValue(platform.rawValue, forHTTPHeaderField: "x-replay-platform")
        if let clientKey {
            guard (1...1024).contains(clientKey.utf8.count),
                  clientKey.utf8.allSatisfy({ (33...126).contains($0) }) else {
                throw ReplayConfigurationError.invalidClientKey
            }
            request.setValue(clientKey, forHTTPHeaderField: "x-replay-client-key")
        }
        template = request
        self.options = options
        self.now = now
        if let post {
            self.post = post
        } else {
            let transport = HTTPTransport(timeout: options.requestTimeout)
            self.post = { try await transport.post($0) }
        }
    }

    deinit { worker?.cancel() }

    func clear() {
        worker?.cancel()
        worker = nil
        queue.removeAll()
        queuedBytes = 0
        retryAt = 0
        backoff = 1
    }

    func enqueue(_ batch: HeatmapBatch) {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        guard let data = try? encoder.encode(batch), data.count <= options.maxQueueBytes else { return }
        while queue.count >= options.maxQueuedBatches || queuedBytes + data.count > options.maxQueueBytes {
            removeFirst()
        }
        queue.append(Entry(data))
        queuedBytes += data.count
    }

    private func removeFirst() { queuedBytes -= queue.removeFirst().body.count }

    /// Concurrent flushes join one FIFO drain. Keep the client releasable during network waits.
    @discardableResult
    func send(force: Bool = false) -> Task<Void, Never>? {
        if let worker { return worker }
        guard !queue.isEmpty, force || now() >= retryAt else { return nil }
        worker = Task { [weak self, template, post] in
            while !Task.isCancelled, let entry = self?.queue.first {
                var request = template
                request.httpBody = entry.body
                let status = (try? await post(request)) ?? 0
                // Consent can change, or the oldest batch can be evicted, during the await.
                guard !Task.isCancelled, let self else { return }
                if !self.complete(entry, status: status) { break }
            }
            if !Task.isCancelled { self?.worker = nil }
        }
        return worker
    }

    private func complete(_ entry: Entry, status: Int) -> Bool {
        let retry = status == 0 || status == 408 || status == 425 || status == 429 || (500...599).contains(status)
        if retry {
            entry.attempts += 1
            if queue.first === entry, entry.attempts >= options.maxAttempts { removeFirst() }
            // Even an evicted batch's response can signal rate limiting.
            retryAt = now() + backoff
            backoff = min(60, backoff * 2)
            return false
        }
        // Includes 204 (ignored by the server) and permanent client errors.
        if queue.first === entry { removeFirst() }
        retryAt = 0
        backoff = 1
        return true
    }
}
