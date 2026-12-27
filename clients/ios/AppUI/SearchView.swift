import ShougLinkCore
import SwiftUI

struct SearchView: View {
    let client: LinkClient
    let copy: (URL) -> Void
    @State private var query = ""
    @State private var favorites = false
    @State private var links: [ShortLink] = []
    @State private var cursor: String?
    @State private var busy = false
    @State private var error = ""
    @State private var generation = UUID()
    @State private var loaded = false

    var body: some View {
        List {
            Toggle("お気に入りのみ", isOn: $favorites).accessibilityIdentifier("favorites")
            if busy { ProgressView("読み込み中") }
            if !error.isEmpty {
                Label(error, systemImage: "exclamationmark.triangle")
                Button("再試行") { load() }
            } else if !busy && links.isEmpty {
                Text(loaded ? "該当するリンクはありません。" : "キーボードの検索を押してください。")
            }
            ForEach(links) { link in
                NavigationLink {
                    Form { ResultSections(item: link, sharing: false, copy: copy) }
                        .navigationTitle("リンク")
                } label: {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(link.title.isEmpty ? link.host : link.title).font(.headline)
                        Text(link.shortURL.absoluteString).font(.subheadline).foregroundStyle(.secondary)
                    }
                }.accessibilityIdentifier("row-" + link.id)
            }
            if let cursor, !busy {
                Button("さらに読み込む") { load(after: cursor) }.accessibilityIdentifier("next")
            }
        }
        .navigationTitle("リンクを検索")
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "空欄で最近のリンク")
        .onSubmit(of: .search) { load() }
        .onChange(of: query) { _, value in
            reset()
            if value.isEmpty { load() }
        }
        .onChange(of: favorites) { _, _ in load() }
        .task { if !loaded && query.isEmpty { load() } }
    }

    private func reset() {
        generation = UUID()
        busy = false
        error = ""
        loaded = false
        links = []
        cursor = nil
    }

    private func load(after: String? = nil) {
        if after == nil { reset() }
        let current = generation
        let term = query
        let onlyFavorites = favorites
        busy = true
        error = ""
        Task {
            defer { if current == generation { busy = false } }
            do {
                let result = try await client.list(query: term, cursor: after, favorites: onlyFavorites)
                guard current == generation else { return }
                let shown = Set(links.map(\.id))
                links += result.links.filter { !shown.contains($0.id) }
                cursor = result.nextCursor
                loaded = true
            } catch { if current == generation { self.error = LinkError.message(error) } }
        }
    }
}
