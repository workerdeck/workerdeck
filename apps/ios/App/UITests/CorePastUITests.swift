import XCTest

// A past agent conversation reads as one: the dated banner over the transcript, and no composer to type into.
final class CorePastUITests: XCTestCase {
  @MainActor
  func testAPastConversationIsReadOnly() throws {
    let app = launchPreview("corepast")
    let banner = app.descendants(matching: .any).matching(identifier: "past-banner").firstMatch
    XCTAssertTrue(banner.waitForExistence(timeout: 10))
    XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Past conversation")).firstMatch.exists)
    XCTAssertTrue(text(app, containing: "Past turn").waitForExistence(timeout: 5))
    XCTAssertFalse(app.textViews["Message"].exists)
    snap(app, "past")
  }
}
