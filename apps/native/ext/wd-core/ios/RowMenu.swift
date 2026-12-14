import UIKit

@_silgen_name("wd_transcript_menu")
func wdTranscriptMenu(_ handle: UInt64, _ binding: UInt64, _ token: UInt64, _ row: Int32)

@_silgen_name("wd_transcript_react")
func wdTranscriptReact(_ handle: UInt64, _ kind: UnsafePointer<CChar>, _ id: UnsafePointer<CChar>, _ emoji: UnsafePointer<CChar>)

@_silgen_name("wd_transcript_background")
func wdTranscriptBackground(_ handle: UInt64, _ callId: UnsafePointer<CChar>)

// The worker's `menu_payload`: every action carries its own argument, so nothing is looked up by row when it runs.
struct RowMenuSpec: Decodable, Sendable {
  struct Target: Decodable, Sendable {
    let kind: String
    let id: String
  }

  struct Pick: Decodable, Sendable {
    let emoji: String
    let glyph: String
    let mine: Bool
  }

  struct Chip: Decodable, Sendable {
    let target: Target
    let emoji: String
    let glyph: String
    let mine: Bool
    let count: Int
  }

  struct React: Decodable, Sendable {
    let target: Target
    let picks: [Pick]
    let chips: [Chip]
  }

  let token: UInt64
  let row: Int
  let copy: String?
  let background: String?
  let react: React?

  var isEmpty: Bool { copy == nil && background == nil && react == nil }
}

// A row's long-press menu: the press asks the worker with a fresh token, and only the answer to the latest press shows.
// The picker toggles on the row's target, a chip on the target it was drawn for (master `Presence.tsx`).
@MainActor
final class TranscriptRowMenu: NSObject, @preconcurrency UIEditMenuInteractionDelegate {
  private lazy var interaction = UIEditMenuInteraction(delegate: self)
  private var asked: (token: UInt64, point: CGPoint)?
  private var shown: RowMenuSpec?
  private var token: UInt64 = 0
  var handle: UInt64 = 0
  var onSelectText: ((Int, CGPoint) -> Void)?

  func install(on view: UIView) {
    view.addInteraction(interaction)
  }

  func ask(row: Int, at point: CGPoint, binding: UInt64) {
    guard handle != 0 else { return }
    token &+= 1
    asked = (token, point)
    wdTranscriptMenu(handle, binding, token, Int32(clamping: row))
  }

  func reset() {
    asked = nil
    shown = nil
    interaction.dismissMenu()
  }

  func answered(_ spec: RowMenuSpec) {
    guard let asked, asked.token == spec.token else { return }
    self.asked = nil
    shown = spec
    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    interaction.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: asked.point))
  }

  func editMenuInteraction(
    _ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration, suggestedActions: [UIMenuElement]
  ) -> UIMenu? {
    guard let spec = shown else { return nil }
    return menu(spec, at: configuration.sourcePoint)
  }

  private func menu(_ spec: RowMenuSpec, at point: CGPoint) -> UIMenu {
    let handle = handle
    var sections: [UIMenuElement] = []
    if let react = spec.react {
      let picks = react.picks.map { pick in
        reaction(pick.glyph, label: Self.label(pick.emoji), mine: pick.mine, handle: handle, target: react.target, emoji: pick.emoji)
      }
      sections.append(UIMenu(options: .displayInline, children: picks))
      let chips = react.chips.map { chip in
        reaction(
          "\(chip.glyph) \(chip.count)", label: Self.label(chip.emoji), mine: chip.mine, handle: handle, target: chip.target,
          emoji: chip.emoji)
      }
      if !chips.isEmpty { sections.append(UIMenu(options: .displayInline, children: chips)) }
    }
    var rest: [UIMenuElement] = []
    if let copy = spec.copy {
      rest.append(UIAction(title: "Copy", image: UIImage(systemName: "doc.on.doc")) { _ in UIPasteboard.general.string = copy })
    }
    let row = spec.row
    rest.append(
      UIAction(title: "Select Text", image: UIImage(systemName: "selection.pin.in.out")) { [weak self] _ in
        self?.onSelectText?(row, point)
      })
    if let call = spec.background {
      rest.append(
        UIAction(title: "Run in Background", image: UIImage(systemName: "arrow.down.right.and.arrow.up.left")) { _ in
          call.withCString { wdTranscriptBackground(handle, $0) }
        })
    }
    sections.append(UIMenu(options: .displayInline, children: rest))
    return UIMenu(children: sections)
  }

  private func reaction(
    _ title: String, label: String, mine: Bool, handle: UInt64, target: RowMenuSpec.Target, emoji: String
  ) -> UIAction {
    let action = UIAction(title: title) { _ in
      target.kind.withCString { kind in
        target.id.withCString { id in emoji.withCString { wdTranscriptReact(handle, kind, id, $0) } }
      }
    }
    action.state = mine ? .on : .off
    action.accessibilityLabel = mine ? "Remove \(label)" : label
    return action
  }

  private static func label(_ emoji: String) -> String {
    switch emoji {
    case "heart": return "Heart"
    case "thumbs_up": return "Thumbs up"
    case "laugh": return "Laugh"
    default: return "Celebrate"
    }
  }
}
