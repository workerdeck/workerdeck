import SwiftUI
import UIKit

/// Process-wide reader preferences, persisted to `UserDefaults`.
///
/// One object for the whole app rather than a per-session choice: how a
/// transcript should read is a property of the reader, not of the session being
/// read. Follows the house pattern (`SessionListModel.config`) - `@Observable`,
/// injected defaults, `didSet` persist - rather than `@AppStorage`, so the
/// storage stays testable and the keys stay namespaced in one place.
@MainActor
@Observable
final class AppSettings {
  /// Catch-up mode: whether reopening a session marks where you left off - the
  /// recap seam, the faded rows above it and the "N new since" bar. On by
  /// default, matching the other two clients. Off is for a reader who hops
  /// between sessions constantly, for whom the marker is noise rather than news.
  var catchUpMode: Bool {
    didSet { defaults.set(catchUpMode, forKey: Self.catchUpKey) }
  }

  /// Thinking rows in the transcript, folded to one line. Lines the model wrote to the reader as
  /// thinking are drawn as replies and never hidden.
  var showThinking: Bool {
    didSet { defaults.set(showThinking, forKey: Self.thinkingKey) }
  }

  private let defaults: UserDefaults

  private static let catchUpKey = "bi.atomic.workerdeck.ios.catchUpMode"
  private static let thinkingKey = "bi.atomic.workerdeck.ios.showThinking"

  init(defaults: UserDefaults = .standard) {
    self.defaults = defaults
    catchUpMode = defaults.object(forKey: Self.catchUpKey) as? Bool ?? true
    showThinking = defaults.object(forKey: Self.thinkingKey) as? Bool ?? true
  }
}
