import ShougLinkCore
import SwiftUI

@main
struct ShougLinkMenu: App {
    @NSApplicationDelegateAdaptor(Delegate.self) private var delegate

    var body: some Scene {
        MenuBarExtra("shoug-link", systemImage: "link.circle") {
            Button("URL を短縮…") { delegate.show(manualEntry: true) }
            Button("共有と接続を確認…") { delegate.show() }
            Divider()
            Button("shoug-link を終了") { NSApp.terminate(nil) }
        }
    }
}

@MainActor
final class Delegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let browser = AuthenticationBrowser()
    private let review = Review(client: makeClient())
    private var panel: NSWindow?
    private lazy var service = SelectionService { [weak self] selection in
        guard let self else { return false }
        let accepted = review.accept(selection)
        show()
        return accepted
    }

    private static func makeClient() -> LinkClient? {
        let bundle = Bundle.main
        guard bundle.bundleIdentifier == PublicClient.macScheme,
              let metadata = bundle.object(forInfoDictionaryKey: "PublicOAuth") as? [String:String],
              let prefix = bundle.object(forInfoDictionaryKey: "KeychainPrefix") as? String,
              let profile = try? PublicClient(metadata, application: .macOS),
              let store = try? KeychainStore(profile: profile, role: .app, teamPrefix: prefix) else { return nil }
        return LinkClient(profile: profile, role: .app, store: store)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if review.configured { NSApp.servicesProvider = service }
    }

    func show(manualEntry: Bool = false) {
        if manualEntry { review.beginManualEntry() }
        if panel == nil {
            let root = ReviewView(review: review, browser: { [weak self] url in
                guard let self, let panel = self.panel, panel.isVisible else { throw LinkError.callback }
                return try await browser.open(url, application: .macOS, anchor: panel)
            }, write: { text in
                let pasteboard = NSPasteboard.general
                pasteboard.clearContents()
                return pasteboard.setString(text, forType: .string)
            })
            let window = NSWindow(contentViewController: NSHostingController(rootView: root))
            window.title = "shoug-link"
            window.isReleasedWhenClosed = false
            window.isRestorable = false
            window.delegate = self
            window.center()
            panel = window
        }
        NSApp.activate()
        panel?.makeKeyAndOrderFront(nil)
        Task { await review.check() }
    }

    func windowWillClose(_ notification: Notification) {
        browser.cancel()
        review.closed()
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool { canDismiss() }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        canDismiss() ? .terminateNow : .terminateCancel
    }

    private func canDismiss() -> Bool {
        if review.creating { return false }
        guard review.uncertain else { return true }
        let warning = NSAlert()
        warning.messageText = "作成結果が未確認です"
        warning.informativeText = "閉じると同じ操作として再試行できなくなります。管理画面で結果を確認してください。"
        warning.addButton(withTitle: "確認に戻る")
        warning.addButton(withTitle: "再試行を破棄")
        return warning.runModal() == .alertSecondButtonReturn
    }
}
