import ShougLinkCore
import SwiftUI

struct ComposeView: View {
    let client: LinkClient
    @Bindable var form: CreationForm
    let sharing: Bool
    let copy: (URL) -> Void
    var showRecent: (() -> Void)?
    @FocusState private var focused: Bool
    @Environment(\.verticalSizeClass) private var verticalSize

    var body: some View {
        Form {
            if let result = form.result {
                ResultSections(item: result, sharing: sharing, copy: copy)
                if !sharing {
                    Section {
                        Button("別のURLを短縮") { form.another() }.accessibilityIdentifier("another")
                    }
                }
            } else {
                Section {
                    TextField("https://example.com/", text: $form.destination, axis: .vertical)
                        .lineLimit(2...6).keyboardType(.URL).textInputAutocapitalization(.never)
                        .autocorrectionDisabled().focused($focused)
                        .accessibilityLabel("転送先URL").accessibilityIdentifier("destination")
                } header: {
                    Text(sharing ? "共有されたURL" : "転送先URL")
                } footer: {
                    Text("送信前に、クエリやフラグメントに秘密情報がないか確認してください。")
                }
                Section {
                    TextField("名前（任意）", text: $form.title)
                        .focused($focused).accessibilityLabel("名前").accessibilityIdentifier("linkName")
                    TextField("スラッグ（空欄なら自動生成）", text: $form.slug)
                        .keyboardType(.asciiCapable).textInputAutocapitalization(.never)
                        .autocorrectionDisabled().focused($focused)
                        .accessibilityLabel("スラッグ").accessibilityIdentifier("slug")
                } footer: {
                    if !form.slug.isEmpty {
                        Text("英数字で始まる64文字以内の英数字・ハイフン・下線を使えます。大文字は小文字になります。")
                    }
                }
            }
            if form.hasUnconfirmed && !form.retrying {
                Section {
                    Label("前の作成結果が未確認です。", systemImage: "exclamationmark.triangle")
                    Button("未確認の入力に戻す") { form.restoreUnconfirmed() }
                        .accessibilityIdentifier("restoreDraft")
                    if let showRecent { recentButton(showRecent) }
                }
            }
        }
        .contentMargins(.top, verticalSize == .compact ? 4 : nil, for: .scrollContent)
        .disabled(form.sending)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) {
            if form.result == nil { actions }
        }
        .navigationTitle(form.result == nil ? "リンクを短縮" : "作成しました")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func recentButton(_ action: @escaping () -> Void) -> some View {
        Button("最近のリンクを確認", action: action).accessibilityIdentifier("checkRecent")
    }

    private var actions: some View {
        VStack(spacing: 8) {
            if let error = form.error {
                Label(error.localizedDescription, systemImage: "exclamationmark.triangle")
                    .font(.subheadline).accessibilityIdentifier("createError")
            }
            if form.retrying, let showRecent { recentButton(showRecent) }
            Button {
                focused = false
                Task { await form.submit(using: client) }
            } label: {
                HStack {
                    if form.sending { ProgressView() }
                    Label(actionTitle, systemImage: form.retrying ? "arrow.clockwise" : "link.badge.plus")
                }.frame(maxWidth: .infinity, minHeight: 34)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier(sharing ? "shareCreate" : "create")
            .disabled(form.sending || form.error == .retryExpired ||
                      form.destination.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private var actionTitle: String {
        if form.sending { return "作成中" }
        if form.retrying { return "同じ内容で再試行" }
        return form.hasUnconfirmed ? "別の内容で新規作成" : "短縮URLを作成"
    }
}

struct ResultSections: View {
    private struct Code: Identifiable {
        let id = UUID()
        let image: UIImage
    }

    let item: ShortLink
    let sharing: Bool
    let copy: (URL) -> Void
    @State private var copied = false
    @State private var code: Code?
    @State private var generating = false
    @State private var error = ""
    @Environment(\.verticalSizeClass) private var verticalSize

    var body: some View {
        Section("短縮URL") {
            Text(item.shortURL.absoluteString).font(.headline)
                .textSelection(.enabled).accessibilityIdentifier("shortURL")
            Label(item.host, systemImage: "arrow.right.circle").foregroundStyle(.secondary)
            if let period = item.period { PublicationLabel(period: period) }
            if verticalSize == .compact {
                HStack {
                    copyButton.frame(maxWidth: .infinity)
                    qrButton.frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderless)
            } else {
                copyButton
                qrButton
            }
            if !error.isEmpty { Text(error) }
            if !sharing {
                ShareLink(item: item.shortURL) { Label("共有", systemImage: "square.and.arrow.up") }
                Link("管理画面を開く", destination: PublicClient.origin)
            }
        }
        if !item.title.isEmpty {
            Section("名前") {
                Text(verbatim: item.title).fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled).accessibilityIdentifier("fullName")
            }
        }
    }

    private var copyButton: some View {
        Button {
            copy(item.shortURL)
            copied = true
        } label: {
            Label(copied ? "コピーしました" : "コピー", systemImage: copied ? "checkmark" : "doc.on.doc")
                .frame(minHeight: verticalSize == .compact ? 44 : nil)
        }
        .accessibilityIdentifier("copy")
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(2))
            if !Task.isCancelled { copied = false }
        }
    }

    private var qrButton: some View {
        Button {
            Task { await renderQR() }
        } label: {
            Label("QRコードを表示", systemImage: "qrcode")
                .frame(minHeight: verticalSize == .compact ? 44 : nil)
        }
        .disabled(generating)
        .accessibilityIdentifier("showQR")
        .sheet(item: $code) { value in
            NavigationStack {
                VStack(spacing: 12) {
                    Image(uiImage: value.image).interpolation(.none).resizable().scaledToFit()
                        .frame(maxWidth: 360, maxHeight: 360)
                        .accessibilityLabel("短縮URLのQRコード").accessibilityIdentifier("qr")
                    Text(item.shortURL.absoluteString).font(.headline).lineLimit(2)
                        .multilineTextAlignment(.center)
                }
                .padding()
                .navigationTitle("QRコード")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("完了") { code = nil }.accessibilityIdentifier("closeQR")
                    }
                }
            }
        }
    }

    private func renderQR() async {
        guard !generating else { return }
        error = ""
        generating = true
        defer { generating = false }
        let link = item
        do {
            let data = try await Task.detached(priority: .userInitiated) { try QRCode.png(for: link) }.value
            guard let decoded = UIImage(data: data) else { throw LinkError.qr }
            code = Code(image: decoded)
        } catch { self.error = LinkError.message(error) }
    }
}
