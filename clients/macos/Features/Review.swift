import Foundation
import Observation
import ShougLinkCore

@MainActor
@Observable
final class Review {
    private let client: LinkClient?
    private var key: UUID?
    private(set) var selection: CreateLink?
    private(set) var result: ShortLink?
    private(set) var connection: Connection?
    private(set) var busy = false
    private(set) var creating = false
    private(set) var message = ""
    private(set) var copied = false
    private(set) var uncertain = false

    init(client: LinkClient?) {
        self.client = client
    }

    var configured: Bool { client != nil }

    /// Receiving a selection never starts a request, signs in, or overwrites an unfinished action.
    func accept(_ value: CreateLink) -> Bool {
        guard configured, !busy else { return false }
        if let selection { return selection == value }
        reset()
        selection = value
        key = UUID()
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
        key = nil
        selection = nil
        result = nil
        message = ""
        copied = false
        uncertain = false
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
        guard let client, let input = selection, let key, !busy, connection == .connected else { return }
        busy = true
        creating = true
        defer {
            busy = false
            creating = false
        }
        message = ""
        do {
            result = try await client.create(input, key: key)
            selection = nil
            self.key = nil
            uncertain = false
        } catch {
            if (error as? LinkError) == .uncertain { uncertain = true }
            message = LinkError.message(error)
        }
        await sync(client)
    }

    func copy(using write: (String) -> Bool) {
        guard let result, !busy else { return }
        copied = write(result.shortURL.absoluteString)
        message = copied ? "" : "コピーできません。短縮 URL を選択してコピーしてください。"
    }
}
