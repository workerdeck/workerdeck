import SwiftUI

/// App entry.
///
/// One `HostStore` for the whole process (the Keychain-backed list of gateways)
/// and a root that either shows the host manager or the unified session list.
@main
struct WorkerDeckApp: App {
  @State private var hosts = HostStore()
  @State private var settings = AppSettings()
  /// One unread memory for the whole process - the session screen writes marks
  /// into it, the list and the app icon badge count from it.
  @State private var unread = UnreadModel()
  /// The reader's bookmarks - one map for every gateway, the session screen
  /// toggles into it and the rail draws from it.
  @State private var bookmarks = BookmarkModel()

  init() {
    TranscriptStore.start()
  }

  var body: some Scene {
    WindowGroup {
      #if DEBUG
      if let preview = UIPreview.active {
        if UIPreview.still {
          UIPreviewHarness(variant: preview)
            .transaction { $0.disablesAnimations = true }
            .onAppear { UIView.setAnimationsEnabled(false) }
        } else {
          UIPreviewHarness(variant: preview)
        }
      } else {
        root
      }
      #else
      root
      #endif
    }
  }

  private var root: some View {
    RootView()
      .environment(hosts)
      .environment(unread)
      .environment(settings)
      .environment(bookmarks)
  }
}
