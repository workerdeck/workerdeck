import SwiftUI
import WorkerDeckCore
import WorkerDeckKit

/// New project: a folder on the gateway and an optional name. Agents come later, from the project's heading.
struct NewProjectView: View {
  let client: WorkerClient
  let recentCwds: [String]
  let onCreated: () -> Void

  @State private var folder = ""
  @State private var name = ""
  @State private var picking = false
  @State private var creating = false
  @State private var error: String?

  private var dir: String {
    let trimmed = folder.trimmingCharacters(in: .whitespaces)
    return trimmed.count > 1 && trimmed.hasSuffix("/") ? String(trimmed.dropLast()) : trimmed
  }

  var body: some View {
    Form {
      Section("Folder") {
        HStack {
          TextField("/Users/you/projects/app", text: $folder)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .font(.body.monospaced())
          Button {
            picking = true
          } label: {
            Image(systemName: "folder")
          }
          .buttonStyle(.borderless)
          .accessibilityLabel("Browse folders")
        }
        if !recentCwds.isEmpty {
          RecentCwdChips(paths: recentCwds) { folder = $0 }
        }
      }
      Section {
        TextField("Name", text: $name)
      } footer: {
        Text("Saved as .workerdeck.json when the folder has no project yet; empty uses the folder name.")
      }
      if let error {
        Section {
          Text(error).foregroundStyle(.red)
        }
      }
    }
    .navigationTitle("New project")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .confirmationAction) {
        Button("Create") { Task { await create() } }
          .disabled(!dir.hasPrefix("/") || creating)
      }
    }
    .sheet(isPresented: $picking) {
      FolderPickerView(client: client) { folder = $0 }
    }
  }

  private func create() async {
    creating = true
    defer { creating = false }
    do {
      _ = try await client.perform(createProjectCall(dir: dir, name: name, glyph: nil))
      onCreated()
    } catch {
      self.error = "Could not create the project: \(SessionListModel.describe(error))"
    }
  }
}
