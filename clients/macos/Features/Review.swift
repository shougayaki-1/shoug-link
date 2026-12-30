import Foundation
import Observation
import ShougLinkCore

@MainActor
@Observable
final class Review {
    private let client: LinkClient?
    private(set) var selection: CreateLink?
    private(set) var form: CreationForm?
    private(set) var connection: Connection?
    private(set) var busy = false
    private(set) var creating = false
    private(set) var message = ""
    private(set) var copied = false
    var result: ShortLink? { form?.result }
    var uncertain: Bool { form?.hasUnconfirmed == true }

    init(client: LinkClient?) {
        self.client = client
    }

    var configured: Bool { client != nil }

    /// An empty entry is for typing/pasting in the window, not an OS clipboard read.
    /// A service request cannot replace it after the user starts editing.
    @discardableResult
    func beginManualEntry() -> Bool {
        guard configured, !busy, !uncertain, selection == nil else { return false }
        if let form, result == nil {
            return form.destination.isEmpty && form.title.isEmpty && form.slug.isEmpty
        }
        guard result == nil || copied else { return false }
        reset()
        form = CreationForm()
        return true
    }

    /// Receiving a selection never starts a request, signs in, or overwrites an unfinished action.
    func accept(_ value: CreateLink) -> Bool {
        guard configured, !busy else { return false }
        if let selection { return selection == value && form?.input == value }
        if let form, result == nil,
           uncertain || !form.destination.isEmpty || !form.title.isEmpty || !form.slug.isEmpty {
            message = "編集中の内容はそのままです。作成または「クリア」の後に、もう一度サービスを実行してください。"
            return false
        }
        if result != nil && !copied {
            // Do not retain a second selection or lose a URL after a failed copy.
            message = "新しい選択は受け取っていません。コピーまたは「クリア」の後に、もう一度サービスを実行してください。"
            return false
        }
        reset()
        selection = value
        form = CreationForm(value)
        return true
    }

    func reset() {
        guard !busy else { return }
        clearSelection()
    }

    /// A background status check or cancelled sign-in must not retain a closed window's URL.
    func closed() {
        guard !creating else { return }
        clearSelection()
    }

    private func clearSelection() {
        selection = nil
        form = nil
        message = ""
        copied = false
    }

    func check() async {
        guard let client, !busy else { return }
        busy = true
        defer { busy = false }
        await sync(client)
    }

    private func sync(_ client: LinkClient) async {
        do { connection = try await client.connection() }
        catch { connection = nil; message = LinkError.message(error) }
    }

    func connect(open: @MainActor @Sendable (URL) async throws -> URL) async {
        guard let client, !busy else { return }
        busy = true
        defer { busy = false }
        message = ""
        do {
            if connection == .expired { try await client.restoreConnection() }
            else { try await client.signIn(using: open) }
        } catch { message = LinkError.message(error) }
        await sync(client)
    }

    func signOut() async {
        guard let client, !busy else { return }
        reset()
        busy = true
        defer { busy = false }
        do {
            if try await !client.signOut() { message = "端末から削除しました。サーバーでの失効は未確認です。" }
        } catch { message = LinkError.message(error) }
        await sync(client)
    }

    func create() async {
        guard let client, let form, !busy, connection == .connected else { return }
        busy = true
        creating = true
        defer {
            busy = false
            creating = false
        }
        message = ""
        // A retry always sends the immutable draft shown in the confirmation panel.
        if form.hasUnconfirmed { form.restoreUnconfirmed() }
        await form.submit(using: client)
        if form.result != nil { selection = nil }
        await sync(client)
    }

    func copy(using write: (String) -> Bool) {
        guard let result, !busy else { return }
        copied = write(result.shortURL.absoluteString)
        message = copied ? "" : "コピーできません。短縮 URL を選択してコピーしてください。"
    }
}
