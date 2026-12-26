import XCTest

final class FlowTests: XCTestCase {
    @MainActor
    func testShortenSearchAndShare() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages","(ja)","-AppleLocale","ja_JP"]
        app.launch()

        func tap(_ button: XCUIElement) {
            XCTAssertTrue(button.waitForExistence(timeout: 10))
            button.tap()
        }
        func capture(_ title: String) {
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = title
            shot.lifetime = .keepAlways
            add(shot)
        }
        tap(app.buttons["shareFixture"])
        XCTAssertTrue(app.staticTexts["短縮できません"].waitForExistence(timeout: 10))
        tap(app.buttons["finishShare"])
        capture("Signed out")
        tap(app.buttons["signIn"])
        let input = app.descendants(matching: .any)["destination"]
        XCTAssertTrue(input.waitForExistence(timeout: 10))
        input.tap()
        input.typeText("https://source.test/page")
        tap(app.buttons["create"])
        XCTAssertTrue(app.staticTexts["shortURL"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts["shortURL"].label, "https://short.test/demo")
        tap(app.buttons["copy"])
        XCTAssertEqual(app.staticTexts["clipboard"].label, "https://short.test/demo")
        tap(app.buttons["showQR"])
        XCTAssertTrue(app.images["qr"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.frame.contains(app.images["qr"].frame))
        capture("Created link and QR")
        tap(app.buttons["closeQR"])
        tap(app.tabBars.buttons["検索"])
        let link = app.buttons["row-01940000-0000-7000-8000-000000000001"]
        XCTAssertTrue(link.waitForExistence(timeout: 10))
        capture("Recent links")
        let search = app.searchFields.firstMatch
        tap(search)
        search.typeText("demo\n")
        XCTAssertTrue(link.waitForExistence(timeout: 10))
        tap(app.buttons["shareFixture"])
        XCTAssertTrue(input.waitForExistence(timeout: 10))
        XCTAssertEqual(input.value as? String, "https://source.test/shared")
        capture("Share review")
        tap(app.buttons["create"])
        tap(app.buttons["copy"])
        tap(app.buttons["finishShare"])
        tap(app.tabBars.buttons["接続"])
        tap(app.buttons["signOut"])
        tap(app.buttons["signIn"])
        XCTAssertTrue(app.buttons["create"].waitForExistence(timeout: 10))
    }
}
