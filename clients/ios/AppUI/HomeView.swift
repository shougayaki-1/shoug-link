import ShougLinkCore
import SwiftUI

struct HomeView: View {
    private enum Page: Hashable { case create, search, account }

    let client: LinkClient?
    let browser: @MainActor @Sendable (URL) async throws -> URL
    let copy: (URL) -> Void
    @State private var connection: Connection?
    @State private var busy = false
    @State private var reloading = false
    @State private var error = ""
    @State private var warning = ""
    @State private var form = CreationForm()
    @State private var confirmSignOut = false
    @State private var page = Page.create
    @State private var recentChange = UUID()
    @State private var searchSession = UUID()
    @Environment(\.scenePhase) private var scene

    var body: some View {
        Group {
            if let client {
                if connection == .connected {
                    TabView(selection: $page) {
                        Tab("短縮", systemImage: "link", value: Page.create) {
                            NavigationStack {
                                ComposeView(client: client, form: form, sharing: false, copy: copy, showRecent: {
                                    // An old query, favorites filter or detail must not hide a new link.
                                    searchSession = UUID()
                                    page = .search
                                })
                            }
                        }
                        Tab("検索", systemImage: "magnifyingglass", value: Page.search) {
                            NavigationStack { SearchView(client: client, copy: copy, recentChange: recentChange) }
                                .id(searchSession)
                        }
                        Tab("接続", systemImage: "person.crop.circle", value: Page.account) {
                            NavigationStack { account(client) }
                        }
                    }.disabled(busy || reloading)
                } else {
                    NavigationStack { account(client) }
                }
            } else {
                ContentUnavailableView("接続設定がありません", systemImage: "lock.shield",
                                       description: Text("承認済みの接続設定が必要です。"))
            }
        }
        .tint(Color(red: 0.03, green: 0.44, blue: 0.45))
        .task { await reload() }
        .onChange(of: form.result) { _, result in
            if result != nil { recentChange = UUID() }
        }
        .onChange(of: form.hasUnconfirmed) { _, pending in
            if pending { recentChange = UUID() }
        }
        .onChange(of: scene) { _, value in
            if value == .active && !busy { Task { await reload() } }
        }
        .alert("作成結果が未確認です", isPresented: $confirmSignOut) {
            Button("キャンセル", role: .cancel) {}
            Button("再試行を破棄してログアウト", role: .destructive) {
                if let client { signOut(client) }
            }
        } message: {
            Text("ログアウトすると同じ操作として再試行できません。先に一覧で作成結果を確認してください。")
        }
    }

    private func account(_ client: LinkClient) -> some View {
        Form {
            Section {
                Label("shoug-link", systemImage: "link.circle.fill").font(.title.bold())
                Text(client.isProduction ? "本番のリンク管理に接続します。" : "ステージング（検証用）のリンク管理に接続します。")
                    .foregroundStyle(.secondary)
            }
            Section {
                if connection == .signedOut {
                    Button("接続する") {
                        run { try await client.signIn(using: browser) }
                    }.accessibilityIdentifier("signIn")
                } else {
                    if connection == .expired {
                        Text("認証の有効期限が切れています。更新できない場合はログアウトして再接続してください。")
                        Button("接続を更新") { run { try await client.restoreConnection() } }
                            .accessibilityIdentifier("renew")
                    }
                    if connection == .connected {
                        Label("接続済み", systemImage: "checkmark.circle")
                        Link("管理画面を開く", destination: client.managementURL)
                    }
                    if connection == nil && !error.isEmpty {
                        Button("接続を確認") { run {} }.accessibilityIdentifier("checkConnection")
                    }
                    if connection != nil || !error.isEmpty {
                        Button("ログアウト", role: .destructive) {
                            if form.hasUnconfirmed { confirmSignOut = true }
                            else { signOut(client) }
                        }.accessibilityIdentifier("signOut").disabled(form.sending)
                    }
                }
                if busy || reloading { ProgressView("処理中") }
                if !error.isEmpty { Label(error, systemImage: "exclamationmark.triangle") }
                if !warning.isEmpty { Text(warning) }
            }.disabled(busy || reloading)
        }.navigationTitle("接続")
    }

    private func reload(automaticallyRenew: Bool = true) async {
        guard !reloading else { return }
        reloading = true
        defer { reloading = false }
        var local: Connection?
        do {
            local = try await client?.connection()
            if automaticallyRenew { local = try await client?.prepareForForeground() }
            if local == .connected { try await client?.confirmConnection() }
            connection = local
            if connection == .signedOut {
                form = CreationForm()
                page = .create
            }
        }
        catch { connection = local == .expired ? .expired : nil; self.error = LinkError.message(error) }
    }

    private func signOut(_ client: LinkClient) {
        guard !form.sending else { return }
        run {
            form = CreationForm()
            let revoked = try await client.signOut()
            if !revoked { warning = "端末から削除しました。サーバーでの失効は未確認です。" }
        }
    }

    private func run(_ action: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        error = ""
        warning = ""
        Task {
            do { try await action() }
            catch { self.error = LinkError.message(error) }
            // A user-triggered action that already attempted renewal must not repeat it.
            await reload(automaticallyRenew: false)
            busy = false
        }
    }
}
