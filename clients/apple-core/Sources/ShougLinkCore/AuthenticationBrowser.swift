import AuthenticationServices

@MainActor
protocol LoginSession: AnyObject {
    func start() -> Bool
    func cancel()
}

extension ASWebAuthenticationSession: LoginSession {}

/// Holds the presentation window only while this particular login is in progress.
@MainActor
public final class AuthenticationBrowser: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var active: (id: UUID, session: any LoginSession, completion: CheckedContinuation<URL, Error>)?
    private var anchor: ASPresentationAnchor?

    public func open(_ url: URL, application: PublicClient.Application, anchor: ASPresentationAnchor) async throws -> URL {
        try await start { callback in
            let scheme = application == .macOS ? PublicClient.macScheme : PublicClient.scheme
            let session = ASWebAuthenticationSession(url: url, callback: .customScheme(scheme)) { value, error in
                let result = error == nil ? value : nil
                Task { @MainActor in callback(result) }
            }
            self.anchor = anchor
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = true
            return session
        }
    }

    func start(make: (@escaping @MainActor @Sendable (URL?) -> Void) -> any LoginSession) async throws -> URL {
        guard active == nil, !Task.isCancelled else { throw LinkError.callback }
        let id = UUID()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { waiter in
                let session = make { [weak self] value in self?.finish(id, value: value) }
                active = (id, session, waiter)
                if !session.start() { finish(id, value: nil) }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.finish(id, value: nil, cancel: true) }
        }
    }

    public func cancel() {
        guard let active else { return }
        finish(active.id, value: nil, cancel: true)
    }

    private func finish(_ id: UUID, value: URL?, cancel: Bool = false) {
        guard let request = active, request.id == id else { return }
        active = nil
        anchor = nil
        if cancel { request.session.cancel() }
        if let value { request.completion.resume(returning: value) }
        else { request.completion.resume(throwing: LinkError.callback) }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        anchor ?? ASPresentationAnchor()
    }
}
