import UIKit

@_silgen_name("wd_transcript_rail_size")
func wdTranscriptRailSize(_ handle: UInt64, _ binding: UInt64, _ rail: Double, _ viewport: Double)

@_silgen_name("wd_transcript_rail_hit")
func wdTranscriptRailHit(
  _ handle: UInt64, _ binding: UInt64, _ token: UInt64, _ x: Double, _ y: Double, _ width: Double, _ slop: Double)

@_silgen_name("wd_transcript_rail_band")
func wdTranscriptRailBand(
  _ rail: Double, _ total: Double, _ viewport: Double, _ offset: Double, _ top: UnsafeMutablePointer<Double>
) -> Double

@_silgen_name("wd_transcript_scrub_offset")
func wdTranscriptScrubOffset(_ fraction: Double, _ total: Double, _ viewport: Double) -> Double

// The overview rail over the transcript's trailing edge, as master's `.term-scrubber`: the core's clusters, then the
// viewport's band over them. The view is the touch strip; only its trailing `width` is painted.
final class ScrubberRail: UIView {
  static let width: CGFloat = 12
  static let reach: CGFloat = 28
  static let slop: CGFloat = 8

  enum Phase {
    case began, moved, ended, cancelled
  }

  var rail: RailSnapshot? {
    didSet {
      setNeedsDisplay()
      syncPulse()
    }
  }
  var band: (top: CGFloat, height: CGFloat)? {
    didSet {
      if band?.top != oldValue?.top || band?.height != oldValue?.height { setNeedsDisplay() }
    }
  }
  var onTouch: ((Phase, CGPoint) -> Void)?
  private var pulseTimer: Timer?

  // The core placed the clusters for one rail height: until its answer for this height is here, nothing is drawn
  // and no touch lands.
  var ready: Bool {
    guard let rail else { return false }
    return abs(rail.height - bounds.height) < 0.5
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
    isMultipleTouchEnabled = false
    registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: ScrubberRail, _) in view.setNeedsDisplay() }
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    syncPulse()
  }

  private func syncPulse() {
    let pulsing = window != nil && !UIAccessibility.isReduceMotionEnabled && (rail?.clusters.contains { $0.style == 3 } ?? false)
    if pulsing == (pulseTimer != nil) { return }
    pulseTimer?.invalidate()
    pulseTimer = nil
    guard pulsing else { return }
    pulseTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.setNeedsDisplay() }
    }
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    ready && super.point(inside: point, with: event)
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    report(.began, touches)
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
    report(.moved, touches)
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    report(.ended, touches)
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    report(.cancelled, touches)
  }

  private func report(_ phase: Phase, _ touches: Set<UITouch>) {
    guard let touch = touches.first else { return }
    onTouch?(phase, touch.location(in: self))
  }

  override func draw(_ rect: CGRect) {
    guard ready, let rail, let context = UIGraphicsGetCurrentContext() else { return }
    let right = bounds.maxX
    let left = right - Self.width
    let middle = (left + right) / 2
    let still = UIAccessibility.isReduceMotionEnabled
    for item in rail.clusters {
      let x = item.lane == 1 ? middle : left
      let end = item.lane == 0 ? middle : right
      let box = CGRect(x: x, y: item.y, width: end - x, height: item.height)
      let color = (item.hue < 360 ? IdentityColor.ui(item.hue, .name) : TerminalPalette.uiColor(CoreNames.tone(item.tone)))
        .resolvedColor(with: traitCollection)
      switch item.style {
      case 1:
        let head = min(2, box.height)
        context.setFillColor(color.cgColor)
        context.fill(CGRect(x: box.minX, y: box.minY, width: box.width, height: head))
        context.setFillColor(color.withAlphaComponent(0.25).cgColor)
        context.fill(CGRect(x: box.minX, y: box.minY + head, width: box.width, height: box.height - head))
      case 4:
        context.saveGState()
        context.setStrokeColor(color.cgColor)
        context.setLineWidth(1)
        context.setLineDash(phase: 0, lengths: [3, 3])
        context.move(to: CGPoint(x: box.minX, y: box.midY))
        context.addLine(to: CGPoint(x: box.maxX, y: box.midY))
        context.strokePath()
        context.restoreGState()
      case 2:
        context.setFillColor(color.withAlphaComponent(0.55).cgColor)
        context.fill(box)
      case 3 where !still:
        let phase = abs(Date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.2) - 0.6) / 0.6
        context.setFillColor(color.withAlphaComponent(0.3 + 0.7 * phase).cgColor)
        context.fill(box)
      default:
        context.setFillColor(color.cgColor)
        context.fill(box)
      }
    }
    guard let band else { return }
    let faint = TerminalPalette.uiColor(.faint).resolvedColor(with: traitCollection)
    let window = CGRect(x: left, y: band.top, width: Self.width, height: band.height)
    context.setFillColor(faint.withAlphaComponent(0.25).cgColor)
    context.fill(window)
    context.setStrokeColor(faint.cgColor)
    context.setLineWidth(1)
    context.stroke(window.insetBy(dx: 0.5, dy: 0.5))
  }
}

// What the finger is on, beside the rail: where it is in the transcript, then the rows there. Never takes a touch.
final class ScrubberPeek: UIView {
  private static let gap: CGFloat = 4
  private static let pad: CGFloat = 6
  private static let widest: CGFloat = 260
  private let stack = UIStackView()
  private var shown: RailHit?

  override init(frame: CGRect) {
    super.init(frame: frame)
    isHidden = true
    isUserInteractionEnabled = false
    backgroundColor = .systemBackground
    layer.cornerRadius = Self.gap
    layer.borderWidth = 1
    clipsToBounds = true
    stack.axis = .vertical
    addSubview(stack)
    edge()
    registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: ScrubberPeek, _) in view.edge() }
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  private func edge() {
    layer.borderColor = TerminalPalette.uiColor(.faint).resolvedColor(with: traitCollection).withAlphaComponent(0.4).cgColor
  }

  func hide() {
    isHidden = true
    shown = nil
  }

  // `strip` is the rail's painted strip in the superview, `finger` a height inside it.
  func show(_ hit: RailHit, font: UIFont, strip: CGRect, finger: CGFloat) {
    let width = min(Self.widest, strip.minX - 2 * Self.gap) - 2 * Self.pad
    guard width > 0, strip.height > 2 * (Self.gap + Self.pad) else { return hide() }
    if shown != hit {
      shown = hit
      stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
      stack.addArrangedSubview(label(NSAttributedString(string: hit.title), font: font, tone: .faint, lines: 1))
      for line in hit.lines {
        let text = NSMutableAttributedString(string: line.glyph + line.text)
        text.addAttribute(
          .foregroundColor, value: TerminalPalette.uiColor(.dim), range: NSRange(location: 0, length: (line.glyph as NSString).length))
        stack.addArrangedSubview(label(text, font: font, tone: CoreNames.tone(line.tone), lines: line.excerpt ? 2 : 1))
      }
    }
    let fitted = stack.systemLayoutSizeFitting(
      CGSize(width: width, height: UIView.layoutFittingCompressedSize.height),
      withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel)
    let height = min(fitted.height + 2 * Self.pad, strip.height - 2 * Self.gap)
    let top = max(Self.gap, min(finger - height / 2, strip.height - Self.gap - height))
    frame = CGRect(
      x: strip.minX - Self.gap - width - 2 * Self.pad, y: strip.minY + top, width: width + 2 * Self.pad, height: height)
    stack.frame = CGRect(x: Self.pad, y: Self.pad, width: width, height: fitted.height)
    isHidden = false
  }

  private func label(_ text: NSAttributedString, font: UIFont, tone: TermTone, lines: Int) -> UILabel {
    let label = UILabel()
    label.font = font
    label.textColor = TerminalPalette.uiColor(tone)
    label.numberOfLines = lines
    label.lineBreakMode = .byTruncatingTail
    label.attributedText = text
    return label
  }
}
