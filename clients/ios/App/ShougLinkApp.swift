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
            HomeView(client: AppServices.client, browser: { url in
                guard let window = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                    .first(where: { $0.activationState == .foregroundActive })?.keyWindow else { throw LinkError.callback }
                return try await browser.open(url, application: .iOS, anchor: window)
            }, copy: ClientConfiguration.copy)
                .privacySensitive()
                .redacted(reason: scene == .active ? [] : .privacy)
        }
    }
}
