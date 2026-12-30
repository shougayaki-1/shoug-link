import ShougLinkCore
import SwiftUI

struct ReviewView: View {
    let review: Review
    let browser: @MainActor @Sendable (URL) async throws -> URL
    let write: (String) -> Bool
    @State private var discard: Exit?
    @FocusState private var destinationFocused: Bool

    private enum Exit { case reset, signOut }

    private func enterURL() {
        if review.beginManualEntry() { destinationFocused = true }
    }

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
                        if let title = review.form?.sentTitle {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("送信した名前").font(.subheadline).foregroundStyle(.secondary)
                                Text(verbatim: title).fixedSize(horizontal: false, vertical: true)
                                    .textSelection(.enabled).accessibilityIdentifier("sentTitle")
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(2)
                }
                // A new selection can arrive while a long name is scrolled to its end.
                if !review.message.isEmpty {
                    Label(review.message, systemImage: "exclamationmark.triangle")
                        .fixedSize(horizontal: false, vertical: true)
                }
                Divider()
                actions
            }
        }
        .padding(22)
        .frame(minWidth: 392, idealWidth: 468, minHeight: 348, idealHeight: 448)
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
            if review.copied {
                Button("次の URL を入力") { enterURL() }.accessibilityIdentifier("nextURL")
            }
        } else if let form = review.form {
            if let pending = form.unconfirmed {
                Text("再試行する内容").font(.headline)
                Text(verbatim: pending.destinationUrl)
                    .font(.system(.body, design: .monospaced))
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled).accessibilityIdentifier("retryDestination")
                if let title = pending.title { Text("名前　\(title)") }
                if let slug = pending.slug { Text("スラッグ　\(slug)") }
            } else {
                editor(form, original: review.selection)
            }
            if let error = form.error {
                let message = error == .uncertain
                    ? "作成結果を確認できません。管理画面で最近のリンクを確認してから再試行してください。"
                    : error.localizedDescription
                Label(message, systemImage: "exclamationmark.triangle")
                    .fixedSize(horizontal: false, vertical: true)
            }
        } else {
            Label("短縮する URL を確認", systemImage: "text.cursor").font(.headline)
            Button("URL を入力") { enterURL() }.accessibilityIdentifier("manualEntry")
            Text("ほかのアプリで URL を選択し、「サービス」から開くこともできます。").foregroundStyle(.secondary)
            Text("選択したテキストは置き換えません。").foregroundStyle(.secondary)
        }
        if review.connection == .expired {
            Text("期限が切れました。接続を更新できない場合はログアウトして再接続してください。")
        }
    }

    private func editor(_ form: CreationForm, original: CreateLink?) -> some View {
        @Bindable var form = form
        return VStack(alignment: .leading, spacing: 8) {
            Text("転送先 URL").font(.headline)
            TextField("https://example.com/", text: $form.destination, axis: .vertical)
                .font(.system(.body, design: .monospaced)).lineLimit(2...6)
                .autocorrectionDisabled()
                .accessibilityLabel("転送先 URL").accessibilityIdentifier("selection")
                .focused($destinationFocused)
                .onAppear { if original == nil && form.destination.isEmpty { destinationFocused = true } }
            DestinationEditControls(form: form, original: original?.destinationUrl)
            if !form.destinationEdits.isEmpty {
                Text("「?」「#」以降に秘密情報がないか確認してください。外すと転送先が変わることがあります。")
                    .foregroundStyle(.secondary)
            }
            TextField("名前（任意）", text: $form.title)
                .accessibilityLabel("名前").accessibilityIdentifier("linkName")
            TextField("スラッグ（空欄なら自動生成）", text: $form.slug)
                .autocorrectionDisabled().accessibilityLabel("スラッグ").accessibilityIdentifier("slug")
            if !form.destination.isEmpty, let issue = form.inputIssue {
                Label(issue.localizedDescription, systemImage: "exclamationmark.circle")
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("inputCorrection")
            }
        }
        .textFieldStyle(.roundedBorder)
    }

    private var actions: some View {
        HStack(spacing: 10) {
            if review.connection != .signedOut {
                Button("ログアウト") { requestExit(.signOut) }.accessibilityIdentifier("disconnect")
            }
            Spacer()
            if review.form != nil {
                Button("クリア") { requestExit(.reset) }.accessibilityIdentifier("clear")
            }
            if review.result != nil {
                Button(review.copied ? "コピーしました" : "短縮 URL をコピー") { review.copy(using: write) }
                    .buttonStyle(.borderedProminent).accessibilityIdentifier("copy")
            } else if review.connection == .connected {
                if review.form != nil {
                    Button(review.uncertain ? "同じ内容で再試行" : "短縮 URL を作成") {
                        Task { await review.create() }
                    }.buttonStyle(.borderedProminent).accessibilityIdentifier("create")
                        .disabled(!review.uncertain && review.form?.inputIssue != nil
                                  || review.form?.error == .retryExpired)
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
