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
    @State private var connected = false
    @State private var checking = false
    @State private var confirmClose = false

    var body: some View {
        NavigationStack {
            Group {
                if !message.isEmpty {
                    ContentUnavailableView("短縮できません", systemImage: "lock.shield", description: Text(message))
                } else if let form, let client, connected {
                    ComposeView(client: client, form: form, sharing: true, copy: copy,
                                originalDestination: originalDestination, finishAfterCopy: finish)
                } else if let destination = originalDestination, let client {
                    Form {
                        Section("共有されたURL") {
                            Text(destination).textSelection(.enabled)
                        }
                        Section {
                            Label("接続を確認してください", systemImage: "lock.shield")
                            Text(client.automaticSessionRefresh
                                ? "本体を一度開くと、有効期間内は自動更新されます。この画面に戻れた場合は接続を確認できます。閉じた場合はもう一度共有してください。"
                                : "本体で接続を確認してください。閉じた場合はもう一度共有してください。")
                            Button("接続を確認") { Task { await checkConnection(client) } }
                                .disabled(checking)
                                .accessibilityIdentifier("retryShareConnection")
                        }
                    }.navigationTitle("接続を確認")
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
            guard form == nil else { return }
            guard let value = await receive(), let input = try? CreateLink(destination: value.absoluteString) else {
                message = "HTTP または HTTPS のリンクを1件共有してください。"
                return
            }
            originalDestination = input.destinationUrl
            form = CreationForm(input)
            await checkConnection(client)
        }
    }

    private func checkConnection(_ client: LinkClient) async {
        guard !checking else { return }
        checking = true
        defer { checking = false }
        connected = (try? await client.connection()) == .connected
    }
}
