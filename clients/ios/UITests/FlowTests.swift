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
        XCTAssertTrue(app.buttons["retryShareConnection"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["https://source.test/shared"].exists)
        XCTAssertFalse(app.buttons["shareCreate"].exists)
        tap(app.buttons["retryShareConnection"])
        XCTAssertFalse(app.buttons["shareCreate"].exists)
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
        XCTAssertFalse(app.staticTexts["送信した名前"].exists)
        XCTAssertFalse(app.staticTexts["fullName"].exists)
        tap(app.buttons["copy"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/demo01")
        tap(app.descendants(matching: .any)["linkAnalytics"])
        XCTAssertEqual(app.staticTexts["openedWebAddress"].label,
                       "https://link-dev.shoug.org/links/01940000-0000-7000-8000-000000000001/analytics")
        tap(app.buttons["manageWithCopy"])
        XCTAssertEqual(app.staticTexts["openedWebAddress"].label, "https://link-dev.shoug.org")
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/demo01")
        tap(app.buttons["showQR"])
        XCTAssertTrue(app.images["qr"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.frame.contains(app.images["qr"].frame))
        XCTAssertEqual(app.staticTexts["qrShortURL"].label, "https://short.test/demo01")
        tap(app.buttons["copyQR"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/demo01")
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
        tap(app.buttons["showQR"])
        XCTAssertTrue(app.images["qr"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["qrShortURL"].label, "https://short.test/demo02")
        tap(app.buttons["copyQR"])
        tap(app.buttons["closeQR"])
        tap(app.buttons["finishShare"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/demo02")
        tab("接続", in: app)
        tap(app.buttons["signOut"])
        tap(app.buttons["signIn"])
        XCTAssertTrue(app.buttons["create"].waitForExistence(timeout: 10))
    }

    @MainActor
    func testNativeProviderRequiresServerConfirmedSession() {
        let denied = launch("--native-provider-reject-session")
        tap(denied.buttons["signIn"])
        XCTAssertTrue(denied.buttons["checkConnection"].waitForExistence(timeout: 10))
        XCTAssertFalse(denied.buttons["create"].exists)
        XCTAssertTrue(denied.staticTexts["サーバーで接続が確認できません。本体の接続状態を確認してください。"].exists)
        denied.terminate()

        let connected = launch("--native-provider")
        tap(connected.buttons["signIn"])
        XCTAssertTrue(connected.buttons["create"].waitForExistence(timeout: 10))
        tab("検索", in: connected)
        tap(connected.buttons["shareFixture"])
        tap(connected.buttons["shareCreate"])
        XCTAssertTrue(connected.staticTexts["shortURL"].waitForExistence(timeout: 10))
        XCTAssertEqual(connected.staticTexts["shortURL"].label, "https://short.test/demo01")
        tap(connected.buttons["copy"])
        XCTAssertEqual(connected.staticTexts["clipboard"].label, "https://short.test/demo01")
    }

    @MainActor
    func testTemporarySessionFailurePreservesDraftUntilServerConfirmsAgain() {
        let app = launch("--native-provider-temporary-session")
        tap(app.buttons["signIn"])
        let input = app.descendants(matching: .any)["destination"]
        tap(input)
        input.typeText("https://source.test/draft")
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(app.buttons["checkConnection"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["create"].isHittable)
        tap(app.buttons["checkConnection"])
        XCTAssertTrue(input.waitForExistence(timeout: 10))
        XCTAssertEqual(input.value as? String, "https://source.test/draft")
        XCTAssertFalse(app.staticTexts["一時的に接続できません。再確認すると作業を再開できます。"].exists)
    }

    @MainActor
    func testShareCopiesConfirmedShortURLAndReturnsToSender() {
        let app = launch()
        tap(app.buttons["signIn"])
        tab("検索", in: app)
        tap(app.buttons["shareFixture"])
        XCTAssertTrue(app.buttons["shareCreate"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["shortURL"].exists)
        tap(app.buttons["shareCreate"])
        XCTAssertTrue(app.staticTexts["shortURL"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["shortURL"].label, "https://short.test/demo01")
        XCTAssertFalse(app.staticTexts["clipboard"].exists)
        let button = app.buttons["copy"]
        XCTAssertEqual(button.label, "コピーして完了")
        tap(button)
        XCTAssertTrue(app.textFields["search"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["finishShare"].exists)
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/demo01")
    }

    @MainActor
    func testShareReviewsOptionalDestinationEditsBeforeCreating() {
        let app = launch("--share-url-parts")
        tap(app.buttons["signIn"])
        tap(app.buttons["shareFixture"])
        let input = app.descendants(matching: .any)["destination"]
        let original = "https://source.test/shared?ref=example#section"
        XCTAssertTrue(input.waitForExistence(timeout: 10))
        XCTAssertEqual(input.value as? String, original)
        tap(app.buttons["chooseDestinationEdit"])
        tap(app.buttons["omitQuery"])
        XCTAssertEqual(input.value as? String, "https://source.test/shared#section")
        tap(app.buttons["undoDestinationEdit"])
        XCTAssertEqual(input.value as? String, original)
        tap(input)
        input.typeText("2")
        tap(app.buttons["restoreURL"])
        XCTAssertEqual(input.value as? String, original)
        tap(app.buttons["chooseDestinationEdit"])
        tap(app.buttons["omitQueryAndFragment"])
        XCTAssertEqual(input.value as? String, "https://source.test/shared")
        XCTAssertFalse(app.staticTexts["shortURL"].exists)
        let slug = app.textFields["slug"]
        tap(slug)
        slug.typeText("_invalid")
        XCTAssertTrue(app.descendants(matching: .any)["inputCorrection"].exists)
        XCTAssertFalse(app.buttons["shareCreate"].isEnabled)
        XCTAssertFalse(app.staticTexts["shortURL"].exists)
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
        tap(app.buttons["clearSearch"])
        tap(search)
        search.typeText("https://short.test/second\n")
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        capture("Landscape exact search", in: app)
        let direct = app.buttons["copy-01940000-0000-7000-8000-000000000002"]
        XCTAssertTrue(direct.isHittable)
        tap(direct)
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/second")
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
        XCTAssertEqual(app.buttons["create"].label, "別の内容で新規発行")
        tap(app.buttons["restoreDraft"])
        XCTAssertEqual(app.staticTexts["retryName"].label, "名前　Newsletter")
        XCTAssertEqual(app.staticTexts["retrySlug"].label, "スラッグ　az-25")
        tap(app.buttons["create"])
        XCTAssertTrue(app.staticTexts["shortURL"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["shortURL"].label, "https://short.test/az-25")
        XCTAssertEqual(app.staticTexts["fullName"].label, "Newsletter")
        tap(app.buttons["resumeDraft"])
        XCTAssertEqual(title.value as? String, "Newsletter2")
        XCTAssertEqual(slug.value as? String, "Az-25")
    }

    @MainActor
    func testOlderLostReceiptCanBeChosenByNameWithoutLosingEdits() {
        let app = launch("--lose-two-writes")
        tap(app.buttons["signIn"])
        let url = app.descendants(matching: .any)["destination"]
        let name = app.textFields["linkName"]
        let slug = app.textFields["slug"]
        let create = app.buttons["create"]
        tap(url)
        url.typeText("https://source.test/news")
        tap(name)
        name.typeText("Daily")
        tap(create)
        XCTAssertTrue(app.descendants(matching: .any)["createError"].waitForExistence(timeout: 10))
        tap(name)
        name.typeText("2")
        tap(create)
        let choose = app.buttons["chooseDraft"]
        XCTAssertTrue(choose.waitForExistence(timeout: 10))
        XCTAssertEqual(create.label, "同じ内容で再試行")
        capture("Two unconfirmed receipts", in: app)
        tap(slug)
        slug.typeText("_draft")
        capture("Draft during recovery", in: app)
        tap(choose)
        tap(app.buttons["cancelDraft"])
        XCTAssertEqual(slug.value as? String, "_draft")
        tap(choose)
        let choices = app.buttons.matching(identifier: "pendingInput")
        XCTAssertTrue(choices.firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(choices.count, 2)
        XCTAssertTrue(choices.element(boundBy: 0).label.contains("Daily2"))
        let older = choices.element(boundBy: 1)
        XCTAssertTrue(older.label.contains("Daily"))
        XCTAssertTrue(older.label.contains("自動生成"))
        XCTAssertTrue(older.label.contains("https://source.test/news"))
        capture("Choose lost receipt by name", in: app)
        tap(older)
        XCTAssertTrue(app.staticTexts["retryName"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["retryName"].label, "名前　Daily")
        XCTAssertFalse(app.staticTexts["shortURL"].exists)
        capture("Review before retry", in: app)
        tap(create)
        XCTAssertTrue(app.staticTexts["shortURL"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["shortURL"].label, "https://short.test/demo01")
        XCTAssertTrue(app.staticTexts["送信した名前"].exists)
        XCTAssertEqual(app.staticTexts["fullName"].label, "Daily")
        tap(app.buttons["copy"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/demo01")
        capture("Recovered first name", in: app)
        if !app.buttons["restoreDraft"].isHittable { app.swipeUp() }
        tap(app.buttons["restoreDraft"])
        XCTAssertEqual(app.staticTexts["retryName"].label, "名前　Daily2")
        tap(create)
        XCTAssertTrue(app.staticTexts["shortURL"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["shortURL"].label, "https://short.test/demo02")
        XCTAssertEqual(app.staticTexts["fullName"].label, "Daily2")
        tap(app.buttons["copy"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/demo02")
        XCTAssertFalse(choose.exists)
        XCTAssertFalse(app.buttons["restoreDraft"].exists)
        tap(app.buttons["resumeDraft"])
        XCTAssertEqual(name.value as? String, "Daily2")
        XCTAssertEqual(slug.value as? String, "_draft")
        XCTAssertEqual(url.value as? String, "https://source.test/news")
    }

    @MainActor
    func testShareChoosesTheOlderSlugInLandscape() {
        let app = launch("--lose-two-writes")
        tap(app.buttons["signIn"])
        tab("検索", in: app)
        tap(app.buttons["shareFixture"])
        let slug = app.textFields["slug"]
        let create = app.buttons["shareCreate"]
        tap(slug)
        slug.typeText("Plan")
        tap(create)
        XCTAssertTrue(app.descendants(matching: .any)["createError"].waitForExistence(timeout: 10))
        tap(slug)
        slug.typeText("2")
        tap(create)
        let choose = app.buttons["chooseDraft"]
        XCTAssertTrue(choose.waitForExistence(timeout: 10))
        XCUIDevice.shared.orientation = .landscapeRight
        defer { XCUIDevice.shared.orientation = .portrait }
        tap(choose)
        let choices = app.buttons.matching(identifier: "pendingInput")
        XCTAssertTrue(choices.firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(choices.element(boundBy: 0).label.contains("plan2"))
        let older = choices.element(boundBy: 1)
        XCTAssertTrue(older.label.contains("plan"))
        XCTAssertTrue(older.label.contains("https://source.test/shared"))
        capture("Choose lost receipt by slug", in: app)
        tap(older)
        XCTAssertTrue(app.staticTexts["retrySlug"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["retrySlug"].label, "スラッグ　plan")
        tap(app.buttons["editRetry"])
        XCTAssertTrue(slug.waitForExistence(timeout: 10))
        XCTAssertEqual(slug.value as? String, "plan")
        XCTAssertEqual(create.label, "同じ内容で再試行")
        tap(create)
        XCTAssertTrue(app.staticTexts["shortURL"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["shortURL"].label, "https://short.test/plan")
        XCTAssertEqual(app.buttons["copy"].label, "コピー") // Another unconfirmed write is still recoverable.
        tap(app.buttons["finishShare"])
        tap(app.alerts.buttons["確認に戻る"])
        if !app.buttons["restoreDraft"].isHittable { app.swipeUp() }
        tap(app.buttons["restoreDraft"])
        XCTAssertEqual(app.staticTexts["retrySlug"].label, "スラッグ　plan2")
        tap(create)
        XCTAssertTrue(app.staticTexts["shortURL"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["shortURL"].label, "https://short.test/plan2")
        tap(app.buttons["finishShare"])
        XCTAssertTrue(app.textFields["search"].waitForExistence(timeout: 10))
    }

    @MainActor
    func testShareChecksBeforeDroppingARetry() {
        let app = launch("--lose-first-write")
        tap(app.buttons["signIn"])
        XCTAssertTrue(app.buttons["create"].waitForExistence(timeout: 10))
        // Keep the main app's name field out of the shared sheet's query.
        tab("検索", in: app)
        tap(app.buttons["shareFixture"])
        let name = app.textFields["linkName"]
        tap(name)
        name.typeText(" Share guide ")
        tap(app.buttons["shareCreate"])
        XCTAssertTrue(app.descendants(matching: .any)["createError"].waitForExistence(timeout: 10))
        tap(app.buttons["finishShare"])
        tap(app.alerts.buttons["確認に戻る"])
        tap(app.buttons["shareCreate"])
        XCTAssertTrue(app.staticTexts["送信した名前"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["fullName"].label, "Share guide")
        capture("Recovered shared name", in: app)
        XCTAssertEqual(app.buttons["copy"].label, "コピーして完了")
        tap(app.buttons["copy"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/demo01")
    }

    @MainActor
    func testPeriodAndFullNameOnReusableLinks() {
        let app = launch("--windows")
        tap(app.buttons["signIn"])
        tab("検索", in: app)
        let first = "01940000-0000-7000-8000-000000000001"
        let second = "01940000-0000-7000-8000-000000000002"
        let third = "01940000-0000-7000-8000-000000000003"
        let scheduled = app.buttons["row-" + first]
        XCTAssertTrue(scheduled.waitForExistence(timeout: 10))
        XCTAssertTrue(scheduled.label.contains("公開開始前"))
        XCTAssertFalse(scheduled.label.contains("hidden"))
        XCTAssertTrue(app.buttons["row-" + second].label.contains("期限切れ"))
        XCTAssertTrue(app.buttons["row-" + third].label.contains("公開期間を確認できません"))
        capture("Publication periods", in: app)
        tap(app.buttons["copy-" + second])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/ended")
        tap(scheduled)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '公開開始前'"))
            .firstMatch.waitForExistence(timeout: 10))
        tap(app.buttons["copy"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/soon")
        tap(app.buttons["showQR"])
        XCTAssertTrue(app.images["qr"].waitForExistence(timeout: 10))
        tap(app.buttons["closeQR"])
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'hidden'")).firstMatch.exists)
        let fullName = app.staticTexts["fullName"]
        XCTAssertTrue(fullName.waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["送信した名前"].exists)
        XCTAssertEqual(fullName.label, String(repeating: "案内", count: 255) + "末尾")
        app.swipeUp()
        capture("Full link title", in: app)
    }

    @MainActor
    func testVisiblePeriodUpdatesWithoutAnotherSearch() {
        let app = launch("--boundary")
        tap(app.buttons["signIn"])
        tab("検索", in: app)
        let scheduled = app.buttons.matching(NSPredicate(format: "label CONTAINS '公開開始前'")).firstMatch
        XCTAssertTrue(scheduled.waitForExistence(timeout: 10))
        let ending = app.buttons.matching(NSPredicate(format: "label CONTAINS '公開終了予定'")).firstMatch
        tap(ending)
        let expired = app.staticTexts.matching(NSPredicate(format: "label CONTAINS '期限切れ'")).firstMatch
        XCTAssertTrue(expired.waitForExistence(timeout: 10))
        tap(app.buttons["copy"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/window")
    }

    @MainActor
    func testExactAddressDoesNotCopyTheSameSlugOnAnotherHost() {
        let app = launch("--addresses")
        tap(app.buttons["signIn"])
        tab("検索", in: app)
        let first = "01940000-0000-7000-8000-000000000001"
        let second = "01940000-0000-7000-8000-000000000002"
        let query = app.textFields["search"]
        let target = "https://short.test/guide"
        tap(query)
        query.typeText(target + "\n")
        let retry = app.buttons["retrySearch"]
        XCTAssertTrue(retry.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["copy-" + first].exists)
        tap(retry)
        XCTAssertTrue(app.staticTexts["ここまでに一致する短縮URLはありません。"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["copy-" + first].exists)
        tap(app.buttons["next"])
        tap(app.buttons["copy-" + second])
        XCTAssertEqual(app.staticTexts["clipboard"].label, target)
        XCTAssertFalse(app.buttons["row-" + first].exists)
        capture("Exact public URL", in: app)
        tap(app.switches["favorites"].switches.firstMatch)
        XCTAssertTrue(app.staticTexts["該当するリンクはありません。"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["copy-" + first].exists)
        tap(app.buttons["文字列検索"])
        tap(app.buttons["copy-" + first])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://other.test/guide")
        XCTAssertFalse(app.buttons["row-" + second].exists)
        tap(app.buttons["短縮URLに一致"])
        XCTAssertTrue(app.staticTexts["該当するリンクはありません。"].waitForExistence(timeout: 10))
        tap(app.switches["favorites"].switches.firstMatch)
        tap(app.buttons["next"])
        tap(app.buttons["row-" + second])
        XCTAssertTrue(app.staticTexts["shortURL"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["shortURL"].label, target)
    }

    @MainActor
    func testAddressCycleStopsBeforeReturningToAnEarlierBatch() {
        let app = launch("--address-cycle")
        tap(app.buttons["signIn"])
        tab("検索", in: app)
        let query = app.textFields["search"]
        tap(query)
        query.typeText("https://short.test/guide\n")
        tap(app.buttons["next"])
        let retry = app.buttons["retrySearch"]
        XCTAssertTrue(retry.waitForExistence(timeout: 10))
        XCTAssertEqual(retry.label, "最初から検索")
        XCTAssertFalse(app.buttons["next"].exists)
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'copy-'")).firstMatch.exists)
        tap(retry)
        XCTAssertTrue(app.buttons["next"].waitForExistence(timeout: 10))
        XCTAssertFalse(retry.exists)
    }

    @MainActor
    func testLongAddressOnlyOffersAnExactLookup() {
        let app = launch("--long-address")
        tap(app.buttons["signIn"])
        tab("検索", in: app)
        let query = app.textFields["search"]
        let label = String(repeating: "a", count: 63)
        let domain = [label, label, label, String(label.prefix(61))].joined(separator: ".")
        let address = "https://" + domain + "/" + String(repeating: "b", count: 64)
        tap(query)
        query.typeText(address + "\n")
        let row = app.buttons["row-01940000-0000-7000-8000-000000000001"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertEqual(query.value as? String, address)
        XCTAssertFalse(app.buttons["文字列検索"].exists)
        XCTAssertFalse(app.segmentedControls["searchMode"].exists)
        tap(row)
        XCTAssertTrue(app.staticTexts["shortURL"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["shortURL"].label, address)
        XCTAssertFalse(app.staticTexts["clipboard"].exists)
        tap(app.buttons["showQR"])
        XCTAssertTrue(app.images["qr"].waitForExistence(timeout: 10))
        let full = app.staticTexts["qrShortURL"]
        XCTAssertTrue(full.waitForExistence(timeout: 10))
        XCTAssertEqual(full.label, address)
        let copy = app.buttons["copyQR"]
        if !copy.isHittable { app.swipeUp() }
        tap(copy)
        XCTAssertEqual(app.staticTexts["clipboard"].label, address)
        tap(app.buttons["closeQR"])
        XCTAssertEqual(app.staticTexts["shortURL"].label, address)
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
