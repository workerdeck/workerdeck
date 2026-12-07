import Foundation
import Testing

@testable import WorkerDeckKit

@Suite("ImageRefs")
struct ImageRefTests {
  @Test("the placeholder spells the size the gateway stamped")
  func placeholderSpelling() {
    // One spelling, shared with the web client's `imagePlaceholder`: this
    // string is what the box says before the fetch lands, and the phone and the
    // dashboard must not describe the same screenshot differently.
    #expect(TermImage.placeholder(bytes: 343_040) == "image · 335.0 KB")
    #expect(TermImage.unavailable == "image unavailable")
    #expect(TermImage.boxLines == 12)
  }
}
