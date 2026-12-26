import ShougLinkCore
import SwiftUI

struct ComposeView: View {
    let client: LinkClient
    let copy: (URL) -> Void
    let sharing: Bool
    private let sending: (Bool) -> Void
    @State private var destination: String
    @State private var slug = ""
    @State private var result: ShortLink?
    @State private var pending = CreationKeys()
    @State private var error = ""
    @State private var submitting = false
    @FocusState private var focused: Bool

    init(client: LinkClient, initialURL: URL? = nil, sharing: Bool = false, copy: @escaping (URL) -> Void,
         sending: @escaping (Bool) -> Void = { _ in }) {
        self.client = client
        self.sharing = sharing
        self.copy = copy
        self.sending = sending
        _destination = State(initialValue: initialURL?.absoluteString ?? "")
    }

    var body: some View {
        Form {
            if let result {
                ResultSections(item: result, sharing: sharing, copy: copy)
                if !sharing {
                    Section {
                        Button("別のURLを短縮") {
                            self.result = nil
                            destination = ""
                            slug = ""
                            error = ""
                        }.accessibilityIdentifier("another")
                    }
                }
            } else {
                Section {
                    TextField("https://example.com/", text: $destination, axis: .vertical)
                        .lineLimit(2...6).keyboardType(.URL).textInputAutocapitalization(.never)
                        .autocorrectionDisabled().focused($focused)
                        .accessibilityLabel("転送先URL").accessibilityIdentifier("destination")
                        .disabled(submitting)
                } header: {
                    Text(sharing ? "共有されたURL" : "転送先URL")
                } footer: {
                    Text("クエリやフラグメントに秘密情報が含まれていないか、送信前にご確認ください。")
                }
                Section("スラッグ（任意）") {
                    TextField("空欄なら自動生成", text: $slug)
                        .keyboardType(.asciiCapable).textInputAutocapitalization(.never)
                        .autocorrectionDisabled().focused($focused)
                        .accessibilityLabel("スラッグ").accessibilityIdentifier("slug")
                        .disabled(submitting)
                }
                Section {
                    Button {
                        focused = false
                        Task { await submit() }
                    } label: {
                        HStack {
                            Spacer()
                            if submitting { ProgressView() }
                            Label("短縮URLを作成", systemImage: "link.badge.plus")
                            Spacer()
                        }.padding(.vertical, 5)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("create")
                    .disabled(submitting || destination.isEmpty)
                    if !error.isEmpty {
                        Label(error, systemImage: "exclamationmark.triangle")
                            .accessibilityIdentifier("createError")
                    }
                }
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(result == nil ? "リンクを短縮" : "作成しました")
    }

    private func submit() async {
        guard !submitting else { return }
        submitting = true
        sending(true)
        defer {
            submitting = false
            sending(false)
        }
        error = ""
        do {
            let input = try CreateLink(destination: destination, slug: slug)
            let link = try await client.create(input, key: pending.key(for: input))
            pending.complete(input)
            result = link
        } catch { self.error = LinkError.message(error) }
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

    var body: some View {
        Section("短縮URL") {
            Text(item.shortURL.absoluteString).font(.headline)
                .textSelection(.enabled).accessibilityIdentifier("shortURL")
            Label(item.host, systemImage: "arrow.right.circle").foregroundStyle(.secondary)
            Button {
                copy(item.shortURL)
                copied = true
            } label: {
                Label(copied ? "コピーしました" : "コピー", systemImage: copied ? "checkmark" : "doc.on.doc")
            }.accessibilityIdentifier("copy")
            if !sharing {
                ShareLink(item: item.shortURL) { Label("共有", systemImage: "square.and.arrow.up") }
                Link("管理画面を開く", destination: PublicClient.origin)
            }
        }
        Section {
            Button {
                Task { await renderQR() }
            } label: { Label("QRコードを表示", systemImage: "qrcode") }
                .disabled(generating).accessibilityIdentifier("showQR")
            if !error.isEmpty { Text(error) }
        }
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
