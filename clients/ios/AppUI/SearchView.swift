import ShougLinkCore
import SwiftUI

struct SearchView: View {
    let client: LinkClient
    let copy: (URL) -> Void
    let recentChange: UUID
    @State private var query = ""
    @State private var favorites = false
    @State private var links: [ShortLink] = []
    @State private var cursor: String?
    @State private var request: Task<Void, Never>?
    @State private var error = ""
    @State private var loaded = false
    @State private var lastRefresh: UUID?
    @State private var detail: ShortLink?
    @State private var copied: String?
    @FocusState private var focused: Bool
    @Environment(\.verticalSizeClass) private var verticalSize

    var body: some View {
        List {
            Toggle("お気に入りのみ", isOn: $favorites).accessibilityIdentifier("favorites")
            ForEach(links) { link in row(link) }
            if request != nil {
                ProgressView("読み込み中")
            } else if !error.isEmpty {
                Label(error, systemImage: "exclamationmark.triangle")
                Button("再試行") { load(after: cursor) }.accessibilityIdentifier("retrySearch")
            } else if let cursor {
                Button("さらに読み込む") { load(after: cursor) }.accessibilityIdentifier("next")
            } else if links.isEmpty {
                Text(loaded ? "該当するリンクはありません。" : "検索ボタンを押してください。")
            }
        }
        .contentMargins(.top, verticalSize == .compact ? 4 : nil, for: .scrollContent)
        .navigationTitle("リンクを検索")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $detail) { link in
            Form { ResultSections(item: link, sharing: false, copy: copy) }
                .contentMargins(.top, verticalSize == .compact ? 4 : nil, for: .scrollContent)
                .navigationTitle("リンク")
        }
        .safeAreaInset(edge: .top) { searchBar }
        .refreshable { await load().value }
        .onChange(of: query) { _, value in
            reset()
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
        error = ""
        loaded = false
        links = []
        cursor = nil
        copied = nil
    }

    @discardableResult
    private func load(after: String? = nil) -> Task<Void, Never> {
        if !query.isEmpty { focused = false }
        if after == nil { reset() }
        else if let request { return request }
        let term = query
        let onlyFavorites = favorites
        let change = recentChange
        error = ""
        let task = Task {
            defer { if !Task.isCancelled { request = nil } }
            do {
                let page = try await client.list(query: term, cursor: after, favorites: onlyFavorites)
                guard !Task.isCancelled else { return }
                let shown = Set(links.map(\.id))
                links += page.links.filter { !shown.contains($0.id) }
                cursor = page.nextCursor
                loaded = true
                if after == nil && term.isEmpty { lastRefresh = change }
            } catch {
                if !Task.isCancelled { self.error = LinkError.message(error) }
            }
        }
        request = task
        return task
    }
}
