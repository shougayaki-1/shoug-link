import ShougLinkCore
import SwiftUI

struct ReviewView: View {
    let review: Review
    let browser: @MainActor @Sendable (URL) async throws -> URL
    let write: (String) -> Bool
    @State private var discard: Exit?

    private enum Exit { case reset, signOut }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Image(systemName: "link.circle.fill").font(.largeTitle).foregroundStyle(.teal)
                Text("shoug-link").font(.title2.bold())
                Spacer()
                if review.busy { ProgressView().controlSize(.small) }
                if review.connection == .connected {
                    Label("接続済み", systemImage: "checkmark.circle").foregroundStyle(.secondary)
                }
            }
            Divider()
            if !review.configured {
                ContentUnavailableView("接続設定がありません", systemImage: "lock.shield",
                                       description: Text("承認済みの検証版が必要です。"))
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        content
                        if !review.message.isEmpty {
                            Label(review.message, systemImage: "exclamationmark.triangle")
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(2)
                }
                Divider()
                actions
            }
        }
        .padding(22)
        .frame(minWidth: 392, idealWidth: 468, minHeight: 348, idealHeight: 390)
        .tint(Color(red: 0.03, green: 0.44, blue: 0.45))
        .disabled(review.busy)
        .alert("作成結果が未確認です", isPresented: Binding(
            get: { discard != nil }, set: { if !$0 { discard = nil } }
        ), presenting: discard) { action in
            Button("キャンセル", role: .cancel) {}
            Button("再試行を破棄", role: .destructive) { leave(action) }
        } message: { _ in
            Text("同じ操作として再試行できなくなります。管理画面で結果を確認してください。")
        }
    }

    @ViewBuilder private var content: some View {
        if let result = review.result {
            Label("短縮 URL を作成しました", systemImage: "checkmark.circle.fill").font(.headline)
            Text(verbatim: result.shortURL.absoluteString).font(.title3.bold())
                .textSelection(.enabled).accessibilityIdentifier("shortURL")
            Label(result.host, systemImage: "arrow.right.circle").foregroundStyle(.secondary)
        } else if let selection = review.selection {
            Text("選択した URL を確認").font(.headline)
            Text(verbatim: selection.destinationUrl)
                .font(.system(.body, design: .monospaced))
                .fixedSize(horizontal: false, vertical: true)
                .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 8))
                .accessibilityIdentifier("selection")
            Text("クエリやフラグメントに秘密情報が含まれていないか、送信前にご確認ください。")
                .foregroundStyle(.secondary)
        } else {
            Label("ほかのアプリで URL を選択", systemImage: "text.cursor").font(.headline)
            Text("「サービス」から「shoug-link で URL を短縮」を選ぶと、ここで送信内容を確認できます。")
            Text("選択したテキストは置き換えません。").foregroundStyle(.secondary)
        }
        if review.connection == .expired {
            Text("期限が切れました。接続を更新できない場合はログアウトして再接続してください。")
        }
    }

    private var actions: some View {
        HStack(spacing: 10) {
            if review.connection != .signedOut {
                Button("ログアウト") { requestExit(.signOut) }.accessibilityIdentifier("disconnect")
            }
            Spacer()
            if review.result != nil || review.selection != nil {
                Button("クリア") { requestExit(.reset) }.accessibilityIdentifier("clear")
            }
            if review.result != nil {
                Button(review.copied ? "コピーしました" : "短縮 URL をコピー") { review.copy(using: write) }
                    .buttonStyle(.borderedProminent).accessibilityIdentifier("copy")
            } else if review.connection == .connected {
                if review.selection != nil {
                    Button(review.uncertain ? "同じ内容で再試行" : "短縮 URL を作成") {
                        Task { await review.create() }
                    }.buttonStyle(.borderedProminent).accessibilityIdentifier("create")
                }
            } else if let connection = review.connection {
                Button(connection == .expired ? "接続を更新" : "接続する") {
                    Task { await review.connect(open: browser) }
                }.buttonStyle(.borderedProminent).accessibilityIdentifier("connect")
            }
        }
        .controlSize(.large)
    }

    private func requestExit(_ action: Exit) {
        if review.uncertain { discard = action }
        else { leave(action) }
    }
    private func leave(_ action: Exit) {
        switch action {
        case .reset: review.reset()
        case .signOut: Task { await review.signOut() }
        }
    }
}
