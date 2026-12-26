import ShougLinkCore
import SwiftUI

struct SharePanel: View {
    let client: LinkClient?
    let receive: @MainActor () async -> URL?
    let copy: (URL) -> Void
    let finish: () -> Void
    @State private var initial: URL?
    @State private var message = ""
    @State private var sending = false

    var body: some View {
        NavigationStack {
            Group {
                if !message.isEmpty {
                    ContentUnavailableView("短縮できません", systemImage: "lock.shield", description: Text(message))
                } else if let initial, let client {
                    ComposeView(client: client, initialURL: initial, sharing: true, copy: copy,
                                sending: { sending = $0 })
                } else {
                    ProgressView("共有されたリンクを確認中")
                }
            }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完了", action: finish).disabled(sending).accessibilityIdentifier("finishShare")
                }
            }
        }
        .interactiveDismissDisabled(sending)
        .task {
            guard let client else { message = LinkError.unconfigured.localizedDescription; return }
            guard (try? await client.connection()) == .connected else {
                message = "shoug-link 本体で接続を確認し、もう一度共有してください。"
                return
            }
            guard let value = await receive(), CreateLink.webURL(value.absoluteString) != nil else {
                message = "HTTP または HTTPS のリンクを1件共有してください。"
                return
            }
            initial = value
        }
    }
}
