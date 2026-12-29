import XCTest

final class FlowTests: XCTestCase {
    @MainActor
    private func launch(_ arguments: String...) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages","(ja)","-AppleLocale","ja_JP"] + arguments
        app.launch()
        return app
    }

    @MainActor
    private func tap(_ button: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(button.waitForExistence(timeout: 10), file: file, line: line)
        button.tap()
    }

    @MainActor
    private func tab(_ label: String, in app: XCUIApplication) {
        // iPad presents floating buttons outside XCUIElementTypeTabBar.
        tap(app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch)
    }

    @MainActor
    private func capture(_ title: String, in app: XCUIApplication) {
        // XCUIApplication can crop to the old portrait frame after rotating.
        let screenshot = app.frame.width > app.frame.height ? XCUIScreen.main.screenshot() : app.screenshot()
        let shot = XCTAttachment(screenshot: screenshot)
        shot.name = title
        shot.lifetime = .keepAlways
        add(shot)
    }

    @MainActor
    func testShortenSearchAndShare() throws {
        let app = launch()
        tap(app.buttons["shareFixture"])
        XCTAssertTrue(app.staticTexts["短縮できません"].waitForExistence(timeout: 10))
        tap(app.buttons["finishShare"])
        capture("Signed out", in: app)
        tap(app.buttons["signIn"])
        let input = app.descendants(matching: .any)["destination"]
        XCTAssertTrue(input.waitForExistence(timeout: 10))
        input.tap()
        input.typeText("https://source.test/page")
        tap(app.buttons["create"])
        XCTAssertTrue(app.staticTexts["shortURL"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["shortURL"].label, "https://short.test/demo01")
        tap(app.buttons["copy"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/demo01")
        tap(app.buttons["showQR"])
        XCTAssertTrue(app.images["qr"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.frame.contains(app.images["qr"].frame))
        capture("Created link and QR", in: app)
        tap(app.buttons["closeQR"])
        tab("検索", in: app)
        let link = app.buttons["row-01940000-0000-7000-8000-000000000001"]
        XCTAssertTrue(link.waitForExistence(timeout: 10))
        capture("Recent links", in: app)
        let search = app.textFields["search"]
        tap(search)
        search.typeText("demo\n")
        XCTAssertTrue(link.waitForExistence(timeout: 10))
        XCTAssertEqual(search.value as? String, "demo")
        tap(app.buttons["copy-01940000-0000-7000-8000-000000000001"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/demo01")
        XCTAssertTrue(link.exists)
        tap(app.buttons["shareFixture"])
        XCTAssertTrue(input.waitForExistence(timeout: 10))
        XCTAssertEqual(input.value as? String, "https://source.test/shared")
        capture("Share review", in: app)
        tap(app.buttons["shareCreate"])
        tap(app.buttons["copy"])
        tap(app.buttons["finishShare"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/demo02")
        tab("接続", in: app)
        tap(app.buttons["signOut"])
        tap(app.buttons["signIn"])
        XCTAssertTrue(app.buttons["create"].waitForExistence(timeout: 10))
    }

    @MainActor
    func testLandscapeSearchAndQR() {
        let app = launch("--paging")
        tap(app.buttons["signIn"])
        XCTAssertTrue(app.buttons["create"].waitForExistence(timeout: 10))
        XCUIDevice.shared.orientation = .landscapeRight
        defer { XCUIDevice.shared.orientation = .portrait }
        tab("検索", in: app)
        let search = app.textFields["search"]
        tap(search)
        search.typeText("second\n")
        let row = app.buttons["row-01940000-0000-7000-8000-000000000002"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        capture("Landscape search", in: app)
        tap(row)
        tap(app.buttons["copy"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/second")
        tap(app.buttons["showQR"])
        let image = app.images["qr"]
        XCTAssertTrue(image.waitForExistence(timeout: 10))
        XCTAssertTrue(app.frame.contains(image.frame))
        capture("Landscape QR", in: app)
        tap(app.buttons["closeQR"])
        XCTAssertEqual(app.staticTexts["shortURL"].label, "https://short.test/second")
    }

    @MainActor
    func testLostResponseReloadsRecentLinksAndRestoresTheReviewedDraft() {
        let app = launch("--lose-first-write")
        tap(app.buttons["signIn"])
        tab("検索", in: app)
        XCTAssertTrue(app.staticTexts["該当するリンクはありません。"].waitForExistence(timeout: 10))
        tab("短縮", in: app)
        let input = app.descendants(matching: .any)["destination"]
        let title = app.textFields["linkName"]
        let slug = app.textFields["slug"]
        tap(input)
        input.typeText("https://source.test/news")
        tap(title)
        title.typeText("Newsletter")
        tap(slug)
        slug.typeText("Az-25")
        tap(app.buttons["create"])
        XCTAssertTrue(app.descendants(matching: .any)["createError"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.buttons["create"].label, "同じ内容で再試行")
        capture("Unconfirmed", in: app)
        tab("検索", in: app)
        let row = app.buttons["row-01940000-0000-7000-8000-000000000001"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertTrue(row.label.contains("Newsletter"))
        tap(app.switches["favorites"].switches.firstMatch)
        XCTAssertTrue(app.staticTexts["該当するリンクはありません。"].waitForExistence(timeout: 10))
        tab("短縮", in: app)
        tap(app.buttons["checkRecent"])
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        tab("接続", in: app)
        tap(app.buttons["signOut"])
        tap(app.alerts.buttons["キャンセル"])
        tab("短縮", in: app)
        tap(title)
        title.typeText("2")
        XCTAssertEqual(app.buttons["create"].label, "別の内容で新規作成")
        tap(app.buttons["restoreDraft"])
        XCTAssertEqual(title.value as? String, "Newsletter")
        XCTAssertEqual(slug.value as? String, "az-25")
        tap(app.buttons["create"])
        XCTAssertTrue(app.staticTexts["shortURL"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["shortURL"].label, "https://short.test/az-25")
    }

    @MainActor
    func testShareChecksBeforeDroppingARetry() {
        let app = launch("--lose-first-write")
        tap(app.buttons["signIn"])
        XCTAssertTrue(app.buttons["create"].waitForExistence(timeout: 10))
        tap(app.buttons["shareFixture"])
        tap(app.buttons["shareCreate"])
        XCTAssertTrue(app.descendants(matching: .any)["createError"].waitForExistence(timeout: 10))
        tap(app.buttons["finishShare"])
        tap(app.alerts.buttons["確認に戻る"])
        tap(app.buttons["shareCreate"])
        tap(app.buttons["copy"])
        tap(app.buttons["finishShare"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/demo01")
    }

    @MainActor
    func testMoreRetriesTheSamePageAndFiltersStillWork() {
        let app = launch("--paging")
        tap(app.buttons["signIn"])
        tab("検索", in: app)
        let first = "01940000-0000-7000-8000-000000000001"
        let second = "01940000-0000-7000-8000-000000000002"
        tap(app.buttons["next"])
        XCTAssertTrue(app.buttons["retrySearch"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["row-" + first].exists)
        tap(app.buttons["retrySearch"])
        XCTAssertTrue(app.buttons["row-" + second].waitForExistence(timeout: 10))
        XCTAssertEqual(app.buttons.matching(identifier: "row-" + first).count, 1)
        tap(app.buttons["copy-" + second])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/second")
        tap(app.buttons["runSearch"])
        XCTAssertTrue(app.buttons["next"].waitForExistence(timeout: 10))
        tap(app.switches["favorites"].switches.firstMatch)
        XCTAssertTrue(app.buttons["row-" + second].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["row-" + first].exists)
        let search = app.textFields["search"]
        tap(search)
        search.typeText("first1\n")
        XCTAssertTrue(app.staticTexts["該当するリンクはありません。"].waitForExistence(timeout: 10))
        tap(app.buttons["clearSearch"])
        tap(app.buttons["row-" + second])
        XCTAssertTrue(app.staticTexts["shortURL"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["shortURL"].label, "https://short.test/second")
    }
}
