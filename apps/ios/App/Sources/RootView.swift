import SwiftUI
import UserNotifications

/// Root: the unified session list over every configured gateway, or the host
/// manager when there are none yet. There is no "selected" gateway anymore -
/// the gateway is a facet of the one list, not the frame around it.
struct RootView: View {
  @Environment(HostStore.self) private var hosts

  var body: some View {
    Group {
      if hosts.hosts.isEmpty {
        NavigationStack {
          HostListView()
        }
      } else {
        SessionListView()
      }
    }
    .task { _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.badge]) }
  }
}
