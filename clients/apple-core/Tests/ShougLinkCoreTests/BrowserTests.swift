import Foundation
import Testing
@testable import ShougLinkCore

@MainActor
private final class FakeSession: LoginSession {
    var callback: (@MainActor @Sendable (URL?) -> Void)?
    var cancelled = false
    var startable = true
    func start() -> Bool { startable }
    func cancel() { cancelled = true }
    func waitForStart() async throws {
        for _ in 0..<100 where callback == nil { try await Task.sleep(for: .milliseconds(10)) }
        _ = try #require(callback)
    }
}

@MainActor
@Test func lateBrowserCallbackCannotSettleASecondLogin() async throws {
    let browser = AuthenticationBrowser()
    let old = FakeSession()
    let first = Task { try await browser.start { old.callback = $0; return old } }
    try await old.waitForStart()
    browser.cancel()
    await #expect(throws: LinkError.callback) { try await first.value }
    #expect(old.cancelled)

    let next = FakeSession()
    let second = Task { try await browser.start { next.callback = $0; return next } }
    try await next.waitForStart()
    old.callback?(URL(string: "https://callback.test/stale"))
    old.callback?(nil)
    let expected = URL(string: "https://callback.test/current")!
    next.callback?(expected)
    #expect(try await second.value == expected)
    #expect(!next.cancelled)
}

@MainActor
@Test func taskCancellationAndStartFailureReleaseTheBrowser() async throws {
    let browser = AuthenticationBrowser()
    let old = FakeSession()
    let task = Task { try await browser.start { old.callback = $0; return old } }
    try await old.waitForStart()
    task.cancel()
    await #expect(throws: LinkError.callback) { try await task.value }
    #expect(old.cancelled)
    let rejected = FakeSession()
    rejected.startable = false
    await #expect(throws: LinkError.callback) { try await browser.start { _ in rejected } }
    let current = FakeSession()
    let last = Task { try await browser.start { current.callback = $0; return current } }
    try await current.waitForStart()
    old.callback?(nil)
    let expected = URL(string: "https://callback.test/last")!
    current.callback?(expected)
    #expect(try await last.value == expected)
}
