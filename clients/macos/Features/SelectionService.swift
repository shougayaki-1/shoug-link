import AppKit
import ShougLinkCore

/// A one-way Services request. Never read the general pasteboard or replace the caller's selection.
@MainActor
final class SelectionService: NSObject {
    private let receive: (CreateLink) -> Bool

    init(receive: @escaping (CreateLink) -> Bool) {
        self.receive = receive
    }

    @objc(shortenSelection:userData:error:)
    func shortenSelection(_ board: NSPasteboard, userData: String?,
                          error: AutoreleasingUnsafeMutablePointer<NSString?>?) {
        // Service errors may be logged by the OS. Do not include the selected text.
        guard board.name != .general, let items = board.pasteboardItems, items.count == 1,
              let item = items.first, !item.types.contains(.fileURL) else {
            error?.pointee = "HTTP または HTTPS の URL を1件だけ選択してください。"
            return
        }
        let type: NSPasteboard.PasteboardType = item.types.contains(.URL) ? .URL : .string
        guard let raw = item.string(forType: type), raw.utf8.count <= 4096,
              let input = try? CreateLink(destination: raw) else {
            error?.pointee = "HTTP または HTTPS の URL を1件だけ選択してください。"
            return
        }
        guard receive(input) else {
            error?.pointee = "新しい選択は受け取っていません。先に shoug-link の確認画面を完了してください。"
            return
        }
    }
}
