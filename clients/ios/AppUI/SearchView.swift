import ShougLinkCore
import SwiftUI

struct SearchView: View {
    let client: LinkClient
    let copy: (URL) -> Void
    let recentChange: UUID
    @State private var query = ""
    @State private var matchShortURL = true
    @State private var favorites = false
    @State private var links: [ShortLink] = []
    @State private var continuation: LinkSearch?
    @State private var request: Task<Void, Never>?
    @State private var error: LinkError?
    @State private var loaded = false
    @State private var lastRefresh: UUID?
    @State private var detail: ShortLink?
    @State private var copied: String?
    @FocusState private var focused: Bool
    @Environment(\.verticalSizeClass) private var verticalSize

    var body: some View {
        List {
            if !LinkSearch.acceptsText(query) || ShortLink.address(in: query) == nil {
                favoritesToggle
            } else if verticalSize == .compact {
                HStack(spacing: 20) {
                    searchMode
                    favoritesToggle.fixedSize()
                }
            } else {
                searchMode
                favoritesToggle
            }
            ForEach(links) { link in row(link) }
            if request != nil {
                ProgressView("読み込み中")
            } else if let error {
                Label(error.localizedDescription, systemImage: "exclamationmark.triangle")
                Button(error == .repeatedCursor ? "最初から検索" : "再試行") { load(after: continuation) }
                    .accessibilityIdentifier("retrySearch")
            } else if let continuation {
                if links.isEmpty {
                    Text("ここまでに一致する短縮URLはありません。")
                }
                Button(links.isEmpty ? "続きを検索" : "さらに読み込む") { load(after: continuation) }
                    .accessibilityIdentifier("next")
            } else if links.isEmpty {
                Text(loaded ? "該当するリンクはありません。" : "検索ボタンを押してください。")
            }
        }
        .contentMargins(.top, verticalSize == .compact ? 4 : nil, for: .scrollContent)
        .navigationTitle(client.isProduction ? "リンクを検索" : "検証用リンクを検索")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $detail) { link in
            Form { ResultSections(item: link, sharing: false, copy: copy, managementURL: client.managementURL) }
                .contentMargins(.top, verticalSize == .compact ? 4 : nil, for: .scrollContent)
                .navigationTitle(client.isProduction ? "リンク" : "検証用リンク")
        }
        .safeAreaInset(edge: .top) { searchBar }
        .refreshable { await load().value }
        .onChange(of: query) { _, value in
            reset()
            matchShortURL = true
            if value.isEmpty { load() }
        }
        .onChange(of: favorites) { _, _ in load() }
        .task(id: recentChange) {
            if query.isEmpty && lastRefresh != recentChange { load() }
        }
        .task(id: copied) {
            guard copied != nil else { return }
            try? await Task.sleep(for: .seconds(2))
            if !Task.isCancelled { copied = nil }
        }
    }

    private var favoritesToggle: some View {
        Toggle("お気に入りのみ", isOn: $favorites).accessibilityIdentifier("favorites")
    }

    private var searchMode: some View {
        Picker("検索方法", selection: Binding(get: { matchShortURL }, set: {
            matchShortURL = $0
            load()
        })) {
            Text("短縮URLに一致").tag(true)
            Text("文字列検索").tag(false)
        }
        .pickerStyle(.segmented)
        .accessibilityIdentifier("searchMode")
    }

    // A persistent field leaves the iPad tab controls reachable while a filter is active.
    private var searchBar: some View {
        HStack(spacing: 8) {
            HStack(spacing: 4) {
                TextField("空欄で最近のリンク", text: $query)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .focused($focused).submitLabel(.search).onSubmit { load() }
                    .accessibilityLabel("リンクを検索").accessibilityIdentifier("search")
                if !query.isEmpty {
                    Button { query = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                            .frame(width: 44, height: 44)
                    }.accessibilityLabel("検索語を消去").accessibilityIdentifier("clearSearch")
                }
            }
            .padding(.leading, 12)
            .frame(minHeight: 44)
            .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
            Button { load() } label: {
                Image(systemName: query.isEmpty ? "arrow.clockwise" : "magnifyingglass")
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel(query.isEmpty ? "一覧を更新" : "検索する")
            .accessibilityIdentifier("runSearch")
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(.bar)
    }

    private func row(_ link: ShortLink) -> some View {
        HStack(spacing: 8) {
            Button {
                focused = false
                detail = link
            } label: {
                VStack(alignment: .leading, spacing: 5) {
                    Text(link.title.isEmpty ? link.host : link.title).font(.headline).lineLimit(2)
                    Text(link.shortURL.absoluteString).font(.subheadline).foregroundStyle(.secondary)
                    if let period = link.period { PublicationLabel(period: period) }
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("row-" + link.id)
            Button {
                copy(link.shortURL)
                copied = link.id
            } label: {
                Image(systemName: copied == link.id ? "checkmark" : "doc.on.doc")
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(copied == link.id ? "コピーしました" : "短縮URLをコピー")
            .accessibilityValue(link.shortURL.absoluteString)
            .accessibilityIdentifier("copy-" + link.id)
        }
    }

    private func reset() {
        request?.cancel()
        request = nil
        error = nil
        loaded = false
        links = []
        continuation = nil
        copied = nil
    }

    @discardableResult
    private func load(after: LinkSearch? = nil) -> Task<Void, Never> {
        if !query.isEmpty { focused = false }
        if after == nil { reset() }
        else if let request { return request }
        let search = after ?? LinkSearch(query: query, favorites: favorites, matchShortURL: matchShortURL)
        let recent = after == nil && query.isEmpty
        let change = recentChange
        error = nil
        let task = Task {
            defer { if !Task.isCancelled { request = nil } }
            do {
                let page = try await search.load(using: client)
                guard !Task.isCancelled else { return }
                let shown = Set(links.map(\.id))
                links += page.links.filter { !shown.contains($0.id) }
                continuation = page.next
                loaded = true
                if recent { lastRefresh = change }
            } catch {
                guard !Task.isCancelled else { return }
                let failure = error as? LinkError ?? .unavailable
                if failure == .repeatedCursor { continuation = nil }
                self.error = failure
            }
        }
        request = task
        return task
    }
}
