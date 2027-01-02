import ShougLinkCore
import SwiftUI

struct ComposeView: View {
    let client: LinkClient
    @Bindable var form: CreationForm
    let sharing: Bool
    let copy: (URL) -> Void
    var originalDestination: String?
    var finishAfterCopy: (() -> Void)?
    var showRecent: (() -> Void)?
    @FocusState private var focused: Bool
    @State private var choosingInput = false
    @Environment(\.verticalSizeClass) private var verticalSize

    var body: some View {
        Form {
            if let result = form.result {
                ResultSections(item: result, sharing: sharing, copy: copy, managementURL: client.managementURL, name: .sent(form.sentTitle),
                               finishAfterCopy: form.hasUnconfirmed || form.hasDraft ? nil : finishAfterCopy)
                if !sharing && !form.hasDraft {
                    Section {
                        Button("別のURLを短縮") { form.another() }.accessibilityIdentifier("another")
                    }
                }
            } else if let input = form.retryReview {
                Section("再試行する内容") {
                    CreationSummary(input: input)
                    if !form.hasDraft {
                        Button("入力を編集") { form.resumeDraft() }.accessibilityIdentifier("editRetry")
                    }
                }
            } else {
                Section {
                    TextField("https://example.com/", text: $form.destination, axis: .vertical)
                        .lineLimit(2...6).keyboardType(.URL).textInputAutocapitalization(.never)
                        .autocorrectionDisabled().focused($focused)
                        .accessibilityLabel("転送先URL").accessibilityIdentifier("destination")
                    DestinationEditControls(form: form, original: originalDestination)
                } header: {
                    Text(sharing ? "共有されたURL" : "転送先URL")
                } footer: {
                    if form.inputIssue == .destination {
                        issueText(.destination)
                    } else if form.inputIssue == .destinationMissing && (!form.title.isEmpty || !form.slug.isEmpty) {
                        issueText(.destinationMissing)
                    } else if !form.destinationEdits.isEmpty {
                        Text("「?」「#」以降に秘密情報がないか確認してください。外すと転送先が変わることがあります。")
                    }
                }
                Section {
                    TextField("名前（任意）", text: $form.title)
                        .focused($focused).accessibilityLabel("名前").accessibilityIdentifier("linkName")
                    TextField("スラッグ（空欄なら自動生成）", text: $form.slug)
                        .keyboardType(.asciiCapable).textInputAutocapitalization(.never)
                        .autocorrectionDisabled().focused($focused)
                        .accessibilityLabel("スラッグ").accessibilityIdentifier("slug")
                } footer: {
                    if let issue = form.inputIssue, issue == .name || issue == .slug {
                        issueText(issue)
                    } else if !form.slug.isEmpty {
                        Text("英数字で始まる64文字以内の英数字・ハイフン・下線を使えます。大文字は小文字になります。")
                    }
                }
            }
            if form.hasDraft {
                Section {
                    Button("書きかけの入力に戻る") { form.resumeDraft() }
                        .accessibilityIdentifier("resumeDraft")
                }
            }
            if form.hasUnconfirmed && !form.retrying {
                Section {
                    Label("前の作成結果が未確認です。", systemImage: "exclamationmark.triangle")
                    if form.unconfirmedCount == 1 {
                        Button("未確認の入力に戻す") {
                            focused = false
                            form.restoreUnconfirmed()
                        }
                        .accessibilityIdentifier("restoreDraft")
                    }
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
        .navigationTitle((client.isProduction ? "" : "検証版：") + (form.result != nil ? "発行しました" : form.retryReview == nil ? "リンクを短縮" : "再試行"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if form.unconfirmedCount > 1 {
                ToolbarItem(placement: .topBarLeading) {
                    Button("未確認 \(form.unconfirmedCount)件") {
                        focused = false
                        choosingInput = true
                    }
                    .accessibilityLabel("未確認の入力（\(form.unconfirmedCount)件）")
                    .accessibilityIdentifier("chooseDraft")
                }
            }
        }
        .sheet(isPresented: $choosingInput) { inputPicker }
    }

    private func issueText(_ issue: CreationInputIssue) -> some View {
        Label(issue.localizedDescription, systemImage: "exclamationmark.circle")
            .accessibilityIdentifier("inputCorrection")
    }

    private var inputPicker: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(form.unconfirmedInputs, id: \.self) { input in
                        Button {
                            form.restoreUnconfirmed(input)
                            choosingInput = false
                        } label: {
                            VStack(alignment: .leading, spacing: 8) {
                                CreationSummary(input: input)
                                Text("この入力に戻す")
                            }
                            .multilineTextAlignment(.leading)
                            .padding(.vertical, 4)
                        }
                        .accessibilityIdentifier("pendingInput")
                    }
                } header: {
                    Text("初回の送信が新しい順です。選んだだけでは再送しません。")
                }
            }
            .navigationTitle("未確認の入力")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("キャンセル") { choosingInput = false }.accessibilityIdentifier("cancelDraft")
                }
            }
        }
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
                      form.inputIssue != nil)
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private var actionTitle: String {
        if form.sending { return "発行中" }
        if form.retrying { return "同じ内容で再試行" }
        return form.hasUnconfirmed ? "別の内容で新規発行" : "短縮URLを発行"
    }
}

private struct CreationSummary: View {
    let input: CreateLink

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(verbatim: input.title.map { "名前　" + $0 } ?? "名前なし")
                .font(.headline).accessibilityIdentifier("retryName")
            Text("スラッグ　\(input.slug ?? "自動生成")").accessibilityIdentifier("retrySlug")
            Text(verbatim: input.destinationUrl).font(.callout)
                .accessibilityIdentifier("retryDestination")
        }
        .foregroundStyle(Color.primary)
        .fixedSize(horizontal: false, vertical: true)
    }
}

struct ResultSections: View {
    private struct Code: Identifiable {
        let id = UUID()
        let image: UIImage
        let url: URL
    }

    enum Name { case saved, sent(String?) }

    let item: ShortLink
    let sharing: Bool
    let copy: (URL) -> Void
    let managementURL: URL
    var name = Name.saved
    var finishAfterCopy: (() -> Void)?
    @Environment(\.openURL) private var openURL
    @State private var copied = false
    @State private var qrCopied = false
    @State private var code: Code?
    @State private var generating = false
    @State private var error = ""
    @Environment(\.verticalSizeClass) private var verticalSize

    var body: some View {
        Section("短縮URL") {
            Text(item.shortURL.absoluteString).font(.headline)
                .textSelection(.enabled).accessibilityIdentifier("shortURL")
            Label {
                Text("転送先のホスト：\(item.host)")
            } icon: {
                Image(systemName: "arrow.right.circle")
            }
            .foregroundStyle(.secondary)
            .accessibilityIdentifier("destinationHost")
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
            if case let .sent(title?) = name {
                VStack(alignment: .leading, spacing: 4) {
                    Text("送信した名前").font(.subheadline).foregroundStyle(.secondary)
                    fullName(title)
                }
            }
            if !sharing {
                ShareLink(item: item.shortURL) { Label("共有", systemImage: "square.and.arrow.up") }
                Link("このリンクのアクセス分析", destination: managementURL.appending(path: "links").appending(path: item.id).appending(path: "analytics"))
                    .accessibilityIdentifier("linkAnalytics")
                Button {
                    copy(item.shortURL)
                    openURL(managementURL)
                } label: {
                    Label("短縮URLをコピーして管理画面を開く", systemImage: "square.and.arrow.up")
                }
                .accessibilityIdentifier("manageWithCopy")
                Text("管理画面の検索欄に貼り付けると、このリンクを探せます。")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        if case .saved = name, !item.title.isEmpty {
            Section("名前") { fullName(item.title) }
        }
    }

    private func fullName(_ title: String) -> some View {
        Text(verbatim: title).fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled).accessibilityIdentifier("fullName")
    }

    private var copyButton: some View {
        Button {
            copy(item.shortURL)
            if let finishAfterCopy { finishAfterCopy() } else { copied = true }
        } label: {
            Label(finishAfterCopy != nil ? "コピーして完了" : copied ? "コピーしました" : "コピー", systemImage: copied ? "checkmark" : "doc.on.doc")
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
                ScrollView {
                    VStack(spacing: 12) {
                        Image(uiImage: value.image).interpolation(.none).resizable().scaledToFit()
                            .frame(maxWidth: verticalSize == .compact ? 180 : 360,
                                   maxHeight: verticalSize == .compact ? 160 : 360)
                            .accessibilityLabel("短縮URLのQRコード").accessibilityIdentifier("qr")
                        Text(value.url.absoluteString).font(.callout.monospaced())
                            .multilineTextAlignment(.center)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("qrShortURL")
                        Button {
                            copy(value.url)
                            qrCopied = true
                        } label: {
                            Label(qrCopied ? "コピーしました" : "短縮URLをコピー",
                                  systemImage: qrCopied ? "checkmark" : "doc.on.doc")
                                .frame(minHeight: 44)
                        }
                        .accessibilityIdentifier("copyQR")
                        .buttonStyle(.bordered)
                    }
                    .frame(maxWidth: .infinity)
                    .padding()
                }
                .task(id: qrCopied) {
                    guard qrCopied else { return }
                    try? await Task.sleep(for: .seconds(2))
                    if !Task.isCancelled { qrCopied = false }
                }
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
        qrCopied = false
        generating = true
        defer { generating = false }
        let link = item
        do {
            let data = try await Task.detached(priority: .userInitiated) { try QRCode.png(for: link) }.value
            guard let decoded = UIImage(data: data) else { throw LinkError.qr }
            code = Code(image: decoded, url: link.shortURL)
        } catch { self.error = LinkError.message(error) }
    }
}
