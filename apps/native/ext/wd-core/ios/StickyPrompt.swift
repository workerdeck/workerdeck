import UIKit

@_silgen_name("wd_transcript_pin")
func wdTranscriptPin(_ handle: UInt64, _ row: Int32)

// The human's last prompt above the top edge stays pinned there as one line; the next prompt pushes it out. Content
// offsets throughout: a row's blank line above belongs to the previous turn, so a frame would hand over a line early.
// A prompt pins once its body line passes the edge, and is pushed out by the next row's first line: the name line
// over a body is never covered by its own copy.
enum StickyPrompt {
  struct Pin: Equatable {
    var row: Int
    var offset: CGFloat
  }

  static func resolve(
    promptRows: [Int], contentTop: (Int) -> CGFloat, bodyTop: (Int) -> CGFloat, top: CGFloat, strip: CGFloat
  ) -> Pin? {
    var low = 0
    var high = promptRows.count - 1
    var found: Int?
    while low <= high {
      let mid = (low + high) / 2
      if bodyTop(promptRows[mid]) <= top {
        found = promptRows[mid]
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    guard let row = found, bodyTop(row) < top else { return nil }
    guard let next = promptRows.first(where: { $0 > row }) else { return Pin(row: row, offset: 0) }
    let distance = contentTop(next) - top
    guard distance > 0 else { return nil }
    guard distance < strip else { return Pin(row: row, offset: 0) }
    return Pin(row: row, offset: max(-strip, distance - strip))
  }
}

// One line drawn by the row cell itself, so the pinned copy is pixel for pixel the row it stands for, and a rule
// under it. Not selectable: a tap goes to the real row.
final class StickyStrip: UIView {
  static let rule: CGFloat = 1

  private let clip = UIView()
  private let line = TerminalRowCell(frame: .zero)
  private let ruleView = UIView()
  var onTap: (() -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    clipsToBounds = true
    isHidden = true
    clip.backgroundColor = .systemBackground
    line.isUserInteractionEnabled = false
    line.backgroundColor = .systemBackground
    ruleView.backgroundColor = TerminalPalette.uiNestedRule
    clip.addSubview(line)
    clip.addSubview(ruleView)
    addSubview(clip)
    addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
    isAccessibilityElement = true
    accessibilityTraits = .button
    accessibilityLabel = "Go to this prompt"
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  func show(_ termLine: TermLine, typography: TerminalTypography, metrics: TerminalMetrics, bleed: CGFloat, offset: CGFloat) {
    line.configure(lines: [termLine], typography: typography, metrics: metrics, gapAbove: false, bleed: bleed, onPress: { _ in })
    let height = metrics.line
    clip.frame = CGRect(x: 0, y: offset, width: bounds.width, height: height + Self.rule)
    line.frame = CGRect(x: 0, y: 0, width: bounds.width, height: height)
    ruleView.frame = CGRect(x: 0, y: height, width: bounds.width, height: Self.rule)
    isHidden = false
  }

  @objc private func tapped() {
    onTap?()
  }
}
