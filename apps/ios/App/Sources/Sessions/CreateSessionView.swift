import WorkerDeckCore
import WorkerDeckKit
import SwiftUI

/// Create an agent. Everything past its name and cwd has a sane default, so the
/// fast path is "name it, tap a recent directory, tap Create".
struct CreateSessionView: View {
  @Environment(HostContext.self) private var context
  @Environment(\.dismiss) private var dismiss

  /// The form's modal pickers, one at a time.
  private enum Sheet: String, Identifiable {
    case folder, model, mode
    var id: String { rawValue }
  }

  @State private var model: CreateSessionModel
  @State private var sheet: Sheet?
  /// Opened from a project heading: the agent starts in that project, so the folder is shown, not edited.
  private let project: String?
  private let onCreated: (Created) -> Void

  init(form: CreateForm, client: WorkerClient, onCreated: @escaping (Created) -> Void) {
    let model = CreateSessionModel(form: form, client: client)
    _model = State(initialValue: model)
    project = model.fields.cwd.isEmpty ? nil : model.fields.cwd
    self.onCreated = onCreated
  }

  var body: some View {
    @Bindable var model = model
    Form {
      if let message = model.errorMessage {
        Section {
          ErrorBanner(message: message, hint: nil)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
        }
      }

      agentSection(model)

      if let project {
        Section("Project") {
          Text(project)
            .font(.callout.monospaced())
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .truncationMode(.middle)
        }
      } else {
        cwdSection(model)
      }

      if model.state.showsProfilePicker {
        Section("Profile") {
          Picker("Profile", selection: $model.fields.profile) {
            ForEach(model.state.profiles, id: \.name) { profile in
              ProfileLabel(profile: profile).tag(Optional(profile.name))
            }
          }
        }
      }

      // Both of these open the same pickers the session screen uses, so a mode
      // means the same thing (and looks the same) before a session exists as
      // after one does.
      Section("Permissions") {
        PickerRow(label: "Mode", value: model.state.modeLabel) { sheet = .mode }
      }

      Section("Model") {
        if model.state.hasCatalog {
          PickerRow(label: "Model", value: model.state.modelLabel) { sheet = .model }
        } else if model.state.modelOptions.isEmpty {
          // No list to offer: an engine that ships no catalog and a profile
          // that declares no ids. The id still has to be typeable.
          TextField("Model id", text: $model.fields.model)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
        } else {
          Picker("Model", selection: $model.fields.model) {
            ForEach(model.state.modelOptions, id: \.self) { option in
              Text(option).tag(option)
            }
          }
        }
        // Present exactly when the record (or the chosen catalog row) offers
        // efforts - never a control that silently does nothing.
        if !model.state.effortOptions.isEmpty {
          Picker("Effort", selection: $model.fields.reasoningEffort) {
            Text("Default").tag("")
            ForEach(model.state.effortOptions, id: \.self) { effort in
              Text(effort).tag(effort)
            }
          }
        }
      }

      Section {
        TextField("Ask for something, or leave blank", text: $model.fields.prompt, axis: .vertical)
          .lineLimit(3...8)
      } header: {
        Text("Initial prompt")
      } footer: {
        Text("Optional. Slash commands work here too, e.g. `/wrapup`.")
      }
    }
    .navigationTitle(model.state.title)
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .confirmationAction) {
        if model.isSubmitting {
          ProgressView()
        } else {
          Button(model.state.submitLabel) {
            Task {
              if let created = await model.submit() { onCreated(created) }
            }
          }
          .disabled(!model.canSubmit)
        }
      }
    }
    .sheet(item: $sheet) { sheet in
      switch sheet {
      case .folder:
        FolderPickerView(client: model.fileClient) { path in
          model.fields.cwd = path
        }
      case .model:
        ModelPickerSheet(picker: model.modelPicker, onSelect: { model.fields.model = $0 ?? "" })
      case .mode:
        ModePickerSheet(picker: model.modePicker, onSelect: { model.fields.permissionMode = $0 })
      }
    }
    .task { await model.loadProfiles() }
  }
}

extension CreateSessionView {
  @ViewBuilder
  fileprivate func cwdSection(_ model: CreateSessionModel) -> some View {
    @Bindable var model = model
    Section {
      HStack(spacing: 8) {
        TextField("/Users/you/projects/app", text: $model.fields.cwd)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .font(.callout.monospaced())
        // Typing an absolute path on a phone is the worst part of this form.
        // The picker browses the server's roots; the field stays authoritative,
        // so a path that isn't browsable can still be entered by hand.
        Button {
          sheet = .folder
        } label: {
          Image(systemName: "folder")
        }
        .buttonStyle(.plain)
        .foregroundStyle(.tint)
        .accessibilityLabel("Browse folders")
      }
      if !context.recentCwds.isEmpty {
        RecentCwdChips(paths: context.recentCwds) { model.fields.cwd = $0 }
      }
    } header: {
      Text("Working directory")
    }
  }

  @ViewBuilder
  fileprivate func agentSection(_ model: CreateSessionModel) -> some View {
    @Bindable var model = model
    Section {
      TextField("Name", text: $model.fields.agentName)
        .textInputAutocapitalization(.words)
        .autocorrectionDisabled()
        .accessibilityIdentifier("create-name")
      if !model.state.leads.isEmpty {
        Picker("Team", selection: $model.fields.lead) {
          Text("None").tag(String?.none)
          ForEach(model.state.leads, id: \.agentId) { lead in
            Text(lead.name).tag(Optional(lead.agentId))
          }
        }
      }
      if model.state.showsSharing {
        Picker("Sharing", selection: $model.sharing) {
          Text("Private").tag(Sharing.private)
          Text("Shared").tag(Sharing.shared)
        }
      }
    } header: {
      Text("Agent")
    } footer: {
      Text("An agent keeps its name, avatar and team across conversations.")
    }
  }
}

/// A form row that opens a picker sheet: label, current value, chevron. Shaped
/// like a `Picker` row so the form reads as one thing.
private struct PickerRow: View {
  let label: String
  let value: String
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack {
        Text(label)
          .foregroundStyle(.primary)
        Spacer(minLength: 8)
        Text(value)
          .foregroundStyle(.secondary)
          .lineLimit(1)
          .truncationMode(.middle)
        Image(systemName: "chevron.right")
          .font(.caption.weight(.semibold))
          .foregroundStyle(.tertiary)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}

/// Tappable recents. Horizontally scrolling so a long path list never wraps the
/// form into a wall of text.
struct RecentCwdChips: View {
  let paths: [String]
  let onSelect: (String) -> Void

  var body: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 6) {
        ForEach(paths, id: \.self) { path in
          Button {
            onSelect(path)
          } label: {
            Text(Fmt.lastComponent(path))
              .font(.caption)
              .padding(.horizontal, 10)
              .padding(.vertical, 5)
              .background(Color.secondary.opacity(0.14), in: Capsule())
          }
          .buttonStyle(.plain)
          .accessibilityLabel(path)
        }
      }
      .padding(.vertical, 2)
    }
    .scrollClipDisabled()
  }
}

private struct ProfileLabel: View {
  let profile: FormProfile

  var body: some View {
    HStack(spacing: 6) {
      Text(profile.name)
        .foregroundStyle(profile.unavailable ? .secondary : .primary)
      Text(profile.engine)
        .font(.caption2)
        .foregroundStyle(.secondary)
      // Greyed, never hidden: availability is display-only and the probe can
      // be stale - the row stays selectable.
      if profile.unavailable {
        Text("unavailable")
          .font(.caption2)
          .foregroundStyle(.orange)
      }
    }
  }
}
