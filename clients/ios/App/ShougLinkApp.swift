import AuthenticationServices
import ShougLinkCore
import SwiftUI

enum AppServices {
    static let client = ClientConfiguration.load(role: .app)
    static func connected() throws -> LinkClient {
        guard let client else { throw LinkError.unconfigured }
        return client
    }
}

@main
struct ShougLinkApp: App {
    private let browser = AuthenticationBrowser()
    @Environment(\.scenePhase) private var scene
    var body: some Scene {
        WindowGroup {
            HomeView(client: AppServices.client, browser: { url in try await browser.open(url) },
                     copy: ClientConfiguration.copy)
                .privacySensitive()
                .redacted(reason: scene == .active ? [] : .privacy)
        }
    }
}

@MainActor
private final class AuthenticationBrowser: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var active: ASWebAuthenticationSession?
    private var anchor: UIWindow?
    private var pending: CheckedContinuation<URL, Error>?

    func open(_ url: URL) async throws -> URL {
        guard active == nil,
              let window = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive })?.keyWindow else { throw LinkError.callback }
        anchor = window
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { completion in
                pending = completion
                let session = ASWebAuthenticationSession(url: url, callback: .customScheme(PublicClient.scheme)) {
                    [weak self] callback, error in
                    let result = error == nil ? callback : nil
                    Task { @MainActor in self?.finish(result) }
                }
                session.presentationContextProvider = self
                session.prefersEphemeralWebBrowserSession = true
                active = session
                if !session.start() { finish(nil) }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.active?.cancel(); self?.finish(nil) }
        }
    }

    private func finish(_ url: URL?) {
        guard let pending else { return }
        self.pending = nil
        active = nil
        anchor = nil
        if let url { pending.resume(returning: url) }
        else { pending.resume(throwing: LinkError.callback) }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        anchor ?? ASPresentationAnchor()
    }
}
