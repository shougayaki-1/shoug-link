import ShougLinkCore
import SwiftUI

struct SharePanel: View {
    let client: LinkClient?
    let receive: @MainActor () async -> URL?
    let copy: (URL) -> Void
    let finish: () -> Void
    @State private var form: CreationForm?
    @State private var originalDestination: String?
    @State private var message = ""
    @State private var confirmClose = false

    var body: some View {
        NavigationStack {
            Group {
                if !message.isEmpty {
                    ContentUnavailableView("短縮できません", systemImage: "lock.shield", description: Text(message))
                } else if let form, let client {
                    ComposeView(client: client, form: form, sharing: true, copy: copy,
                                originalDestination: originalDestination, finishAfterCopy: finish)
                } else {
                    ProgressView("共有されたリンクを確認中")
                }
            }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完了") {
                        if form?.hasUnconfirmed == true { confirmClose = true }
                        else { finish() }
                    }.disabled(form?.sending == true).accessibilityIdentifier("finishShare")
                }
            }
        }
        .interactiveDismissDisabled(form?.sending == true || form?.hasUnconfirmed == true)
        .alert("作成結果が未確認です", isPresented: $confirmClose) {
            Button("確認に戻る", role: .cancel) {}
            Button("再試行を破棄して閉じる", role: .destructive, action: finish)
        } message: {
            Text("閉じると同じ操作として再試行できません。次の作成前に本体の一覧を確認してください。")
        }
        .task {
            guard let client else { message = LinkError.unconfigured.localizedDescription; return }
            guard (try? await client.connection()) == .connected else {
                message = client.automaticSessionRefresh
                    ? "shoug-link 本体を一度開いてから、もう一度共有してください。有効期間内なら自動更新され、再ログインは不要です。"
                    : "shoug-link 本体で接続を確認し、もう一度共有してください。"
                return
            }
            guard form == nil else { return }
            guard let value = await receive(), let input = try? CreateLink(destination: value.absoluteString) else {
                message = "HTTP または HTTPS のリンクを1件共有してください。"
                return
            }
            originalDestination = input.destinationUrl
            form = CreationForm(input)
        }
    }
}
