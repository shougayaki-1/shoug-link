import AppKit
import ShougLinkCore
import SwiftUI
import Testing
@testable import ShougLinkMenu

@MainActor
@Test func serviceReadsExactlyOneSelection() throws {
    var selected: CreateLink?
    let service = SelectionService { input in selected = input; return true }
    #expect(service.responds(to: NSSelectorFromString("shortenSelection:userData:error:")))
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    var failure: NSString?
    let value = "https://source.test/page?query=synthetic#chosen"
    #expect(board.setString(value, forType: .string))
    service.shortenSelection(board, userData: nil, error: &failure)
    #expect(failure == nil)
    #expect(selected?.destinationUrl == value)
    #expect(board.string(forType: .string) == value)
}

@MainActor
@Test func serviceRejectsMultipleAndUnsafeSelections() throws {
    var count = 0
    let service = SelectionService { _ in count += 1; return true }
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    for raw in ["not a URL", "file:///synthetic", "https://user:pass@source.test/", "javascript:alert(1)",
                "https://source.test/\nhttps://other.test", "https://source.test/" + String(repeating: "a", count: 4096)] {
        var failure: NSString?
        board.clearContents()
        #expect(board.setString(raw, forType: .string))
        service.shortenSelection(board, userData: nil, error: &failure)
        #expect(failure != nil)
        #expect(!String(failure ?? "").contains(raw))
    }
    board.clearContents()
    let entries = ["https://source.test/one", "https://source.test/two"].map { url in
        let item = NSPasteboardItem()
        item.setString(url, forType: .URL)
        return item
    }
    #expect(board.writeObjects(entries))
    var failure: NSString?
    service.shortenSelection(board, userData: nil, error: &failure)
    #expect(failure != nil)
    #expect(count == 0)
}

private final class Memory: CredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: Credentials?
    func read() -> Credentials? { lock.withLock { value } }
    func save(_ credentials: Credentials) { lock.withLock { value = credentials } }
    func clear() { lock.withLock { value = nil } }
}

private let destination = "https://source.test/shared?example=1#page"
private let metadata = [
    "issuerHost":"synthetic.cloudflareaccess.com", "clientID":"test-desktop", "resourcePath":"/api/v1",
    "authorizationPath":"/authorize", "tokenPath":"/token", "revocationPath":"/revoke",
]

private actor OfflineTransport: HTTPTransport {
    private(set) var keys: [String] = []
    private(set) var payloads: [Data] = []
    private(set) var calls = 0
    private let loseFirst: Bool
    private let expected: [String:String]

    init(loseFirst: Bool = false, expected: [String:String] = ["destinationUrl":destination]) {
        self.loseFirst = loseFirst
        self.expected = expected
    }

    func send(_ request: URLRequest, limit: Int) async throws -> Reply {
        calls += 1
        guard request.httpMethod == "POST", let url = request.url else { throw LinkError.invalid }
        if url.host == metadata["issuerHost"] {
            #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
            if url.path == "/revoke" { return Reply(status: 200, contentType: "application/json", data: Data()) }
            #expect(url.path == "/token")
            let grant = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
            #expect(grant.contains("redirect_uri=org.shoug.link.macos.staging%3A%2Foauth%2Fcallback"))
            let json = #"{"access_token":"oauth:demo","token_type":"Bearer","expires_in":900}"#
            return Reply(status: 200, contentType: "application/json", data: Data(json.utf8))
        }
        #expect(url.host == PublicClient.origin.host)
        #expect(url.path == "/api/v1/links")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer oauth:demo")
        let payload = try #require(request.httpBody)
        let body = try JSONDecoder().decode([String:String].self, from: payload)
        #expect(body == expected)
        payloads.append(payload)
        let key = try #require(request.value(forHTTPHeaderField: "Idempotency-Key"))
        #expect(UUID(uuidString: key) != nil)
        keys.append(key)
        if loseFirst && keys.count == 1 { throw LinkError.unavailable }
        let slug = expected["slug"] ?? "demo01"
        let target = try #require(expected["destinationUrl"])
        let json = """
        {"id":"01940000-0000-7000-8000-000000000001","slug":"\(slug)","status":"active","revision":1,
         "shortUrl":"https://short.test/\(slug)","destinationUrl":"\(target)","createdAt":"2026-12-01T00:00:00.000Z"}
        """
        return Reply(status: 201, contentType: "application/json", data: Data(json.utf8),
                     etag: #""sl-01940000-0000-7000-8000-000000000001-v1""#)
    }
}

@MainActor
private func syntheticLogin(_ url: URL) throws -> URL {
    let query = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
    #expect(query.contains(URLQueryItem(name: "code_challenge_method", value: "S256")))
    let state = try #require(query.first { $0.name == "state" }?.value)
    return URL(string: PublicClient.macScheme + ":/oauth/callback?state=" + state + "&code=demo")!
}

@MainActor
private func reviewFor(_ transport: OfflineTransport) throws -> Review {
    let profile = try PublicClient(metadata, application: .macOS)
    return Review(client: LinkClient(profile: profile, role: .app, store: Memory(), transport: transport))
}

@MainActor
@Test func acceptanceRequiresConfirmationAndReusesKey() async throws {
    let transport = OfflineTransport(loseFirst: true)
    let review = try reviewFor(transport)
    let service = SelectionService(receive: review.accept)
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    #expect(board.setString(destination, forType: .URL))
    var failure: NSString?
    service.shortenSelection(board, userData: nil, error: &failure)
    #expect(failure == nil)
    #expect(review.selection?.destinationUrl == destination)
    await review.check()
    #expect(review.connection == .signedOut)
    await review.create()
    #expect(await transport.calls == 0)
    await review.connect(open: syntheticLogin)
    #expect(review.connection == .connected)
    #expect(await transport.keys.isEmpty)
    await review.create()
    #expect(review.uncertain)
    board.clearContents()
    #expect(board.setString("https://other.test/new", forType: .URL))
    service.shortenSelection(board, userData: nil, error: &failure)
    #expect(failure != nil)
    #expect(review.selection?.destinationUrl == destination)
    await review.create()
    #expect(!review.uncertain)
    #expect(review.selection == nil)
    let keys = await transport.keys
    #expect(keys.count == 2 && Set(keys).count == 1)
    let output = NSPasteboard.withUniqueName()
    defer { output.releaseGlobally() }
    review.copy { _ in false }
    #expect(!review.copied)
    review.copy { output.setString($0, forType: .string) }
    #expect(review.copied)
    #expect(output.string(forType: .string) == "https://short.test/demo01")
    await review.signOut()
    #expect(review.connection == .signedOut)
    #expect(review.result == nil)
    #expect(await transport.calls == 4)
}

@MainActor
@Test(arguments: [false, true])
func aNewServiceRequestCannotReplaceAnUncopiedResult(copyFailed: Bool) async throws {
    let transport = OfflineTransport()
    let review = try reviewFor(transport)
    let service = SelectionService(receive: review.accept)
    #expect(try review.accept(CreateLink(destination: destination)))
    await review.connect(open: syntheticLogin)
    await review.create()
    let previous = try #require(review.result)
    if copyFailed {
        review.copy { _ in false }
        #expect(review.message.contains("コピーできません"))
    }

    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    let next = try CreateLink(destination: "https://other.test/second?hidden#private")
    #expect(board.setString(next.destinationUrl, forType: .URL))
    var error: NSString?
    service.shortenSelection(board, userData: nil, error: &error)
    #expect(error != nil && !String(error ?? "").contains("hidden"))
    #expect(review.message.contains("クリア") && !review.message.contains("hidden"))
    #expect(review.result == previous && review.selection == nil && !review.copied)
    await review.create()
    #expect(await transport.keys.count == 1)

    if copyFailed {
        var written = ""
        review.copy { written = $0; return true }
        #expect(review.copied && written == previous.shortURL.absoluteString)
    } else {
        review.reset()
    }
    #expect(review.selection == nil)
    error = nil
    service.shortenSelection(board, userData: nil, error: &error)
    #expect(error == nil && review.selection == next && review.form?.input == next)
    #expect(review.message.isEmpty && !review.copied && review.result == nil)
    #expect(board.string(forType: .URL) == next.destinationUrl)
    #expect(await transport.keys.count == 1)
}

@MainActor
@Test func reviewEditsOnlyTheLocalDraftAndRetriesTheReviewedBody() async throws {
    let target = "https://source.test/shared"
    let transport = OfflineTransport(loseFirst: true,
        expected: ["destinationUrl":target, "title":"共有資料", "slug":"review-27"])
    let review = try reviewFor(transport)
    let service = SelectionService(receive: review.accept)
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    #expect(board.setString(destination, forType: .string))
    var failure: NSString?
    service.shortenSelection(board, userData: nil, error: &failure)
    #expect(failure == nil)
    await review.check()
    await review.connect(open: syntheticLogin)
    let form = try #require(review.form)
    #expect(form.destinationEdits.contains(.removeBoth))
    form.editDestination(.removeBoth)
    #expect(form.destination == target)
    #expect(!form.canRestoreSharedDestination(destination))
    form.undoDestinationEdit()
    #expect(form.destination == destination)
    #expect(await transport.keys.isEmpty)
    form.editDestination(.removeBoth)
    #expect(board.string(forType: .string) == destination)
    form.title = "  共有資料  "
    form.slug = "invalid slug"
    #expect(form.inputIssue == .slug)
    await review.create()
    #expect(form.error == .input && !review.uncertain)
    #expect(await transport.keys.isEmpty)
    form.slug = "Review-27"
    service.shortenSelection(board, userData: nil, error: &failure)
    #expect(failure != nil && form.destination == target)
    await review.create()
    #expect(review.uncertain && review.result == nil)
    #expect(form.unconfirmed?.slug == "review-27" && form.unconfirmed?.title == "共有資料")
    // A late edit notification must not change the payload while the panel shows a retry.
    form.destination = "https://other.test/late"
    form.title = "別の資料"
    await review.create()
    let keys = await transport.keys
    let payloads = await transport.payloads
    #expect(keys.count == 2 && Set(keys).count == 1)
    #expect(payloads.count == 2 && Set(payloads).count == 1)
    #expect(review.result?.shortURL.absoluteString == "https://short.test/review-27")
    #expect(form.sentTitle == "共有資料" && review.result?.title == "")
    #expect(board.string(forType: .string) == destination)
    review.closed()
    #expect(review.form == nil && review.result == nil)
}

@MainActor
@Test func unconfiguredBuildAcceptsNoSelection() async throws {
    let review = Review(client: nil)
    let link = try CreateLink(destination: destination)
    #expect(!review.accept(link))
    #expect(!review.beginManualEntry())
    #expect(review.form == nil)
    await review.connect(open: syntheticLogin)
    #expect(review.connection == nil)
    #expect(review.selection == nil)
}

@MainActor
@Test func manualEntryPreservesTypedDraftAndDoesNotSendOnOpen() async throws {
    let transport = OfflineTransport()
    let review = try reviewFor(transport)
    #expect(review.beginManualEntry())
    let original = try #require(review.form)
    #expect(original.destination == "" && review.selection == nil)
    #expect(review.beginManualEntry() && review.form === original)
    original.destination = destination
    original.title = "合成資料"
    let other = try CreateLink(destination: "https://other.test/new")
    #expect(!review.beginManualEntry())
    #expect(!review.accept(other))
    #expect(review.form === original && original.destination == destination && original.title == "合成資料")
    await review.create()
    #expect(await transport.calls == 0)
    review.reset()
    #expect(review.form == nil)
    #expect(review.beginManualEntry())
    #expect(review.accept(other))
    #expect(review.selection == other && review.form?.input == other)
}

@MainActor
@Test func manualEntryKeepsUnconfirmedAndUncopiedResultUntilAnExplicitNextEntry() async throws {
    let transport = OfflineTransport(loseFirst: true)
    let review = try reviewFor(transport)
    #expect(review.beginManualEntry())
    let form = try #require(review.form)
    await review.check()
    await review.connect(open: syntheticLogin)
    await review.create()
    #expect(await transport.keys.isEmpty)
    form.destination = destination
    await review.create()
    #expect(review.uncertain && review.selection == nil)
    #expect(!review.beginManualEntry())
    #expect(!(try review.accept(CreateLink(destination: destination))))
    #expect(review.form === form && form.destination == destination)
    await review.create()
    let result = try #require(review.result)
    #expect(!review.beginManualEntry())
    review.copy { _ in false }
    #expect(!review.beginManualEntry() && review.result == result)
    var written = ""
    review.copy { written = $0; return true }
    #expect(review.copied && written == result.shortURL.absoluteString)
    #expect(review.beginManualEntry())
    #expect(review.result == nil && review.form?.destination == "" && review.selection == nil)
    let keys = await transport.keys
    #expect(keys.count == 2 && Set(keys).count == 1)
}

@MainActor
@Test func closingDuringLoginClearsSelection() async throws {
    let transport = OfflineTransport()
    let review = try reviewFor(transport)
    let input = try CreateLink(destination: destination)
    #expect(review.accept(input))
    await review.check()
    await review.connect { _ in
        #expect(review.busy)
        review.closed()
        #expect(review.selection == nil)
        throw LinkError.callback
    }
    #expect(review.connection == .signedOut)
    #expect(review.selection == nil)
    #expect(await transport.calls == 0)
}

// Route synthetic events directly to a transparent, nonactivating test panel.
// This never posts system events, activates an app or grants Accessibility access.
@MainActor
@Test(arguments: [392, 600], [false, true])
func hiddenReviewWindow(width: Int, manual: Bool) async throws {
    _ = NSApplication.shared
    let simulateLoss = width == 392
    let title = "共有資料・会場案内"
    let transport = OfflineTransport(loseFirst: simulateLoss,
        expected: ["destinationUrl": destination, "title": title])
    let review = try reviewFor(transport)
    if manual {
        #expect(review.beginManualEntry())
        review.form?.destination = destination
    } else {
        #expect(try review.accept(CreateLink(destination: destination)))
    }
    review.form?.title = title
    await review.check()
    let output = NSPasteboard.withUniqueName()
    defer { output.releaseGlobally() }
    let root = ReviewView(review: review, browser: syntheticLogin,
                          write: { output.setString($0, forType: .string) })
    let host = NSHostingView(rootView: root.background(Color(nsColor: .windowBackgroundColor)))
    let frame = NSRect(x: -30000, y: -30000, width: width, height: width == 392 ? 348 : 460)
    let window = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                         backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.isRestorable = false
    window.appearance = NSAppearance(named: width == 392 ? .aqua : .darkAqua)
    window.contentView = host
    window.alphaValue = 0
    window.hidesOnDeactivate = false
    window.ignoresMouseEvents = true
    window.collectionBehavior = [.transient, .ignoresCycle]
    window.orderFront(nil)
    defer { window.orderOut(nil); window.close() }

    func pressPrimary(_ label: String, until ready: () -> Bool) async throws {
        host.layoutSubtreeIfNeeded()
        let bitmap = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        if ProcessInfo.processInfo.environment["SL_TEST_SCREENSHOTS"] == "1" {
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".png")
            let png = try #require(bitmap.representation(using: .png, properties: [:]))
            try png.write(to: file, options: .withoutOverwriting)
            print("CAPTURE", width, label, file.path)
        }
        // All primary actions are anchored to the trailing edge of the bottom row.
        let point = NSPoint(x: host.bounds.width - 52, y: 36)
        for (i, type) in [NSEvent.EventType.leftMouseDown, .leftMouseUp].enumerated() {
            let event = try #require(NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                context: nil, eventNumber: i, clickCount: 1, pressure: i == 0 ? 1 : 0))
            window.sendEvent(event)
        }
        for _ in 0..<80 {
            try await Task.sleep(for: .milliseconds(25))
            if ready() && !review.busy { return }
        }
        Issue.record("No response to primary action \(label)")
        throw LinkError.unavailable
    }
    try await pressPrimary("connect") { review.connection == .connected }
    #expect(await transport.keys.isEmpty)
    try await pressPrimary("create") { simulateLoss ? review.uncertain : review.result != nil }
    if simulateLoss {
        #expect(review.result == nil && output.string(forType: .string) == nil)
        try await pressPrimary("retry") { review.result != nil }
    }
    #expect(review.form?.sentTitle == title)
    let next = try CreateLink(destination: "https://other.test/next")
    if simulateLoss {
        #expect(!review.accept(next))
        #expect(review.message.contains("クリア") && review.form?.sentTitle == title)
    }
    try await pressPrimary("copy") { review.copied }
    #expect(output.string(forType: .string) == "https://short.test/demo01")
    #expect(review.accept(next) && review.form?.sentTitle == nil && review.message.isEmpty)
    #expect(window.alphaValue == 0 && !window.isKeyWindow)
    let keys = await transport.keys
    #expect(keys.count == (simulateLoss ? 2 : 1) && Set(keys).count == 1)
}

@Test func serviceHasNoReturnTypeOrSharedKeychain() throws {
    let config = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "Config")
    func plist(_ name: String) throws -> [String:Any] {
        let bytes = try Data(contentsOf: config.appending(path: name))
        let value = try PropertyListSerialization.propertyList(from: bytes, format: nil)
        return try #require(value as? [String:Any])
    }
    let app = try plist("AppInfo.plist")
    #expect(app["LSUIElement"] as? Bool == true)
    let services = try #require(app["NSServices"] as? [[String:Any]])
    try #require(services.count == 1)
    #expect(services[0]["NSReturnTypes"] == nil)
    #expect(services[0]["NSMessage"] as? String == "shortenSelection")
    #expect(services[0]["NSSendTypes"] as? [String] == ["public.utf8-plain-text", "public.url"])
    let profile = try #require(app["PublicOAuth"] as? [String:String])
    #expect(profile.values.allSatisfy { $0.hasPrefix("$(SL_MAC_") })
    #expect(throws: LinkError.unconfigured) { try PublicClient(profile, application: .macOS) }
    let entitlement = try plist("App.entitlements")
    #expect(entitlement["com.apple.security.app-sandbox"] as? Bool == true)
    #expect(entitlement["keychain-access-groups"] as? [String] == ["$(AppIdentifierPrefix)" + PublicClient.macScheme])
}
