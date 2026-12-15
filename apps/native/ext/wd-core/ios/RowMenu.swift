import UIKit

@_silgen_name("wd_transcript_menu")
func wdTranscriptMenu(_ handle: UInt64, _ binding: UInt64, _ token: UInt64, _ row: Int32, _ key: UnsafePointer<UInt8>?, _ keyLen: Int)

@_silgen_name("wd_transcript_react")
func wdTranscriptReact(
  _ handle: UInt64, _ epoch: UInt64, _ kind: UnsafePointer<UInt8>?, _ kindLen: Int, _ id: UnsafePointer<UInt8>?, _ idLen: Int,
  _ emoji: UnsafePointer<UInt8>?, _ emojiLen: Int)

@_silgen_name("wd_transcript_background")
func wdTranscriptBackground(_ handle: UInt64, _ epoch: UInt64, _ callId: UnsafePointer<UInt8>?, _ callLen: Int)

// Strings cross as UTF-8 with their length: an id may hold a NUL, which a C string would cut at.
private func utf8<R>(_ text: String, _ body: (UnsafePointer<UInt8>?, Int) -> R) -> R {
  var text = text
  return text.withUTF8 { body($0.baseAddress, $0.count) }
}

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
  let row: Int?
  let key: String?
  let epoch: UInt64?
  let copy: String?
  let background: String?
  let react: React?

}

// Where a press landed, by the row's key and inside the row, so nothing reads it back as another row after a reshape.
struct RowPress {
  let row: Int
  let key: String
  let inRow: CGPoint
  let inList: CGPoint
}

// A row's long-press menu: the press asks the worker with a fresh token, and only the answer to the latest press shows.
// The picker toggles on the row's target, a chip on the target it was drawn for (master `Presence.tsx`).
@MainActor
final class TranscriptRowMenu: NSObject, @preconcurrency UIEditMenuInteractionDelegate {
  private lazy var interaction = UIEditMenuInteraction(delegate: self)
  private var asked: (token: UInt64, press: RowPress)?
  private var shown: (spec: RowMenuSpec, press: RowPress)?
  private var token: UInt64 = 0
  var handle: UInt64 = 0
  var onSelectText: ((RowPress) -> Void)?

  func install(on view: UIView) {
    view.addInteraction(interaction)
  }

  func ask(_ press: RowPress, binding: UInt64) {
    guard handle != 0 else { return }
    token &+= 1
    asked = (token, press)
    let (handle, token) = (handle, token)
    utf8(press.key) { wdTranscriptMenu(handle, binding, token, Int32(clamping: press.row), $0, $1) }
  }

  // A reshape that moved the pressed row drops the menu: its point and index would name another row.
  func reshaped(_ keys: [String]) {
    guard let press = asked?.press ?? shown?.press else { return }
    if !keys.indices.contains(press.row) || keys[press.row] != press.key { reset() }
  }

  func reset() {
    asked = nil
    shown = nil
    interaction.dismissMenu()
  }

  func answered(_ spec: RowMenuSpec) {
    guard let asked, asked.token == spec.token else { return }
    self.asked = nil
    guard spec.key == asked.press.key, spec.row == asked.press.row, spec.epoch != nil else { return }
    shown = (spec, asked.press)
    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    interaction.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: asked.press.inList))
  }

  func editMenuInteraction(
    _ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration, suggestedActions: [UIMenuElement]
  ) -> UIMenu? {
    guard let shown, let epoch = shown.spec.epoch else { return nil }
    return menu(shown.spec, press: shown.press, epoch: epoch)
  }

  private func menu(_ spec: RowMenuSpec, press: RowPress, epoch: UInt64) -> UIMenu {
    let handle = handle
    var sections: [UIMenuElement] = []
    if let react = spec.react {
      let picks = react.picks.map { pick in
        reaction(
          pick.glyph, label: Self.label(pick.emoji), mine: pick.mine, handle: handle, epoch: epoch, target: react.target,
          emoji: pick.emoji)
      }
      sections.append(UIMenu(options: .displayInline, children: picks))
      let chips = react.chips.map { chip in
        reaction(
          "\(chip.glyph) \(chip.count)", label: Self.label(chip.emoji), mine: chip.mine, handle: handle, epoch: epoch,
          target: chip.target, emoji: chip.emoji)
      }
      if !chips.isEmpty { sections.append(UIMenu(options: .displayInline, children: chips)) }
    }
    var rest: [UIMenuElement] = []
    if let copy = spec.copy {
      rest.append(UIAction(title: "Copy", image: UIImage(systemName: "doc.on.doc")) { _ in UIPasteboard.general.string = copy })
    }
    rest.append(
      UIAction(title: "Select Text", image: UIImage(systemName: "selection.pin.in.out")) { [weak self] _ in
        self?.onSelectText?(press)
      })
    if let call = spec.background {
      rest.append(
        UIAction(title: "Run in Background", image: UIImage(systemName: "arrow.down.right.and.arrow.up.left")) { _ in
          utf8(call) { wdTranscriptBackground(handle, epoch, $0, $1) }
        })
    }
    sections.append(UIMenu(options: .displayInline, children: rest))
    return UIMenu(children: sections)
  }

  private func reaction(
    _ title: String, label: String, mine: Bool, handle: UInt64, epoch: UInt64, target: RowMenuSpec.Target, emoji: String
  ) -> UIAction {
    let action = UIAction(title: title) { _ in
      utf8(target.kind) { kind, kindLen in
        utf8(target.id) { id, idLen in
          utf8(emoji) { wdTranscriptReact(handle, epoch, kind, kindLen, id, idLen, $0, $1) }
        }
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
