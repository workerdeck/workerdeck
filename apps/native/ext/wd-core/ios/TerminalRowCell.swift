import UIKit

// One planned row: the body is one selectable text run, one paragraph per planned line pinned to the grid line; the
// gutter is drawn beside it (never part of the copied text) and the bands behind both.
final class TerminalRowCell: UICollectionViewCell {
  private let backdrop = BackdropView()
  private let gutter = GutterView()
  private let body = BodyTextView()
  private var imageBoxes: [ImageBoxView] = []
  private var press: ((TermPress) -> Void)?
  private var longPress: ((CGPoint) -> Void)?
  private var selectionAtTouchDown = 0
  private var scrollWasMovingAtTouchDown = false
  private var contentOffsetAtTouchDown: CGPoint = .zero
  private var lines: [TermLine] = []
  private var geometry = TerminalRowGeometry(metrics: TerminalMetrics(cell: 8, line: 18, width: 0, fontSize: 13), bleed: 0)
  private var topInset: CGFloat = 0
  private var pulseTimer: Timer?

  var hasStandingSelection: Bool { body.selectedRange.length > 0 }

  override init(frame: CGRect) {
    super.init(frame: frame)
    contentView.addSubview(backdrop)
    contentView.addSubview(body)
    contentView.addSubview(gutter)
    contentView.backgroundColor = .clear
    backgroundColor = .clear

    let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap))
    tap.cancelsTouchesInView = false
    // Simultaneous with the text view's own single tap, or the first tap on a row only makes it first responder.
    tap.delegate = self
    contentView.addGestureRecognizer(tap)

    let hold = UILongPressGestureRecognizer(target: self, action: #selector(handleLongPress))
    contentView.addGestureRecognizer(hold)
    body.delegate = self
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  func configure(
    lines: [TermLine], typography: TerminalTypography, metrics: TerminalMetrics, gapAbove: Bool, bleed: CGFloat,
    read: Bool = false, handle: UInt64 = 0, onPress: @escaping (TermPress) -> Void,
    onLongPress: ((CGPoint) -> Void)? = nil
  ) {
    self.lines = lines
    geometry = TerminalRowGeometry(metrics: metrics, bleed: bleed)
    topInset = gapAbove ? metrics.line : 0
    press = onPress
    longPress = onLongPress
    contentView.alpha = read ? Self.readAlpha : 1

    body.attributedText = TerminalTextRun.make(lines: lines, typography: typography, geometry: geometry)
    gutter.handle = handle
    gutter.set(lines: lines, typography: typography, geometry: geometry)
    backdrop.set(lines: lines, geometry: geometry)
    rebuildImageBoxes(typography: typography, handle: handle)
    setNeedsLayout()
    syncPulse()
  }

  private static let readAlpha: CGFloat = 0.45

  func redrawFaces() {
    gutter.setNeedsDisplay()
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    contentView.alpha = 1
    stopPulse()
    press = nil
    longPress = nil
    endSelecting()
    lines = []
    imageBoxes.forEach { $0.removeFromSuperview() }
    imageBoxes = []
  }

  private func rebuildImageBoxes(typography: TerminalTypography, handle: UInt64) {
    imageBoxes.forEach { $0.removeFromSuperview() }
    imageBoxes = lines.enumerated().compactMap { index, line in
      guard let box = line.image else { return nil }
      let view = ImageBoxView(box: box, lineIndex: index, typography: typography, lineHeight: geometry.metrics.line)
      contentView.insertSubview(view, aboveSubview: body)
      view.load(handle: handle)
      return view
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    syncPulse()
  }

  private func syncPulse() {
    let pulsing = !UIAccessibility.isReduceMotionEnabled && lines.contains { $0.pulsing || $0.mark.moves }
    let ticking = lines.contains { $0.elapsedSince != nil }
    let interval: TimeInterval? = window == nil ? nil : pulsing ? TermGlyph.pulseInterval : ticking ? 1 : nil
    guard let interval else { return stopPulse() }
    if pulseTimer?.timeInterval == interval { return }
    stopPulse()
    pulseTimer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.gutter.setNeedsDisplay() }
    }
  }

  private func stopPulse() {
    pulseTimer?.invalidate()
    pulseTimer = nil
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let frame = CGRect(x: 0, y: topInset, width: bounds.width, height: max(0, bounds.height - topInset))
    backdrop.frame = frame
    gutter.frame = frame
    body.frame = frame
    for view in imageBoxes {
      let x = geometry.bodyX(lines[view.lineIndex])
      view.frame = CGRect(
        x: x, y: topInset + CGFloat(view.lineIndex) * geometry.metrics.line,
        width: max(0, bounds.width - x - geometry.bleed - ScrubberRail.width), height: CGFloat(view.box.lines) * geometry.metrics.line)
    }
  }

  // The body is selectable only after the menu's Select Text, so a long-press offers the row menu, not a word.
  @objc private func handleLongPress(_ recognizer: UILongPressGestureRecognizer) {
    guard recognizer.state == .began, !body.isSelectable, !lines.isEmpty, let longPress else { return }
    longPress(recognizer.location(in: enclosingScrollView ?? contentView))
  }

  func beginSelecting(at point: CGPoint) {
    body.isSelectable = true
    body.becomeFirstResponder()
    let start = body.closestPosition(to: contentView.convert(point, to: body))
    let line = start.flatMap { body.tokenizer.rangeEnclosingPosition($0, with: .paragraph, inDirection: .storage(.forward)) }
    if let line { body.selectedTextRange = line } else { body.selectAll(nil) }
  }

  private func endSelecting() {
    guard body.isSelectable else { return }
    body.selectedTextRange = nil
    body.isSelectable = false
  }

  @objc private func handleTap(_ recognizer: UITapGestureRecognizer) {
    if selectionAtTouchDown > 0 { return endSelecting() }
    guard body.selectedRange.length == 0 else { return }
    // A tap that stopped a momentum scroll recognizes with zero movement, so the scroll state is read at touch down.
    guard !scrollWasMovingAtTouchDown else { return }
    if let scroll = enclosingScrollView, scroll.contentOffset != contentOffsetAtTouchDown { return }
    guard !lines.isEmpty else { return }
    let point = recognizer.location(in: contentView)
    // Clamped, so the blank gap line above a row belongs to it as hit target.
    let raw = Int(((point.y - topInset) / geometry.metrics.line).rounded(.down))
    let index = min(max(raw, 0), lines.count - 1)
    guard let linePress = lines[index].press else { return }
    press?(linePress)
  }

  fileprivate var enclosingScrollView: UIScrollView? {
    var next = superview
    while let view = next {
      if let scroll = view as? UIScrollView { return scroll }
      next = view.superview
    }
    return nil
  }
}

extension TerminalRowCell: UITextViewDelegate {
  func textViewDidChangeSelection(_ textView: UITextView) {
    guard textView.isSelectable, textView.selectedRange.length == 0 else { return }
    DispatchQueue.main.async { [weak self] in
      guard let self, self.body.selectedRange.length == 0 else { return }
      self.endSelecting()
    }
  }
}

extension TerminalRowCell: UIGestureRecognizerDelegate {
  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    selectionAtTouchDown = body.selectedRange.length
    let scroll = enclosingScrollView
    scrollWasMovingAtTouchDown = scroll.map { $0.isDragging || $0.isDecelerating } ?? false
    contentOffsetAtTouchDown = scroll?.contentOffset ?? .zero
    return true
  }

  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    !(other is UIPanGestureRecognizer)
  }
}

struct TerminalRowGeometry {
  var metrics: TerminalMetrics
  var bleed: CGFloat

  func nestedOffset(_ line: TermLine) -> CGFloat {
    line.nested ? 2 * metrics.cell : 0
  }

  func gutterX(_ line: TermLine) -> CGFloat {
    bleed + nestedOffset(line) + CGFloat(line.indent) * metrics.cell
  }

  func bodyX(_ line: TermLine) -> CGFloat {
    gutterX(line) + CGFloat(line.columns) * metrics.cell
  }

  func lineRect(_ index: Int, width: CGFloat) -> CGRect {
    CGRect(x: 0, y: CGFloat(index) * metrics.line, width: width, height: metrics.line)
  }
}

enum TerminalTextRun {
  static func paragraphStyle(for line: TermLine, geometry: TerminalRowGeometry) -> NSParagraphStyle {
    let style = NSMutableParagraphStyle()
    style.minimumLineHeight = geometry.metrics.line
    style.maximumLineHeight = geometry.metrics.line
    style.lineSpacing = 0
    style.paragraphSpacing = 0
    style.paragraphSpacingBefore = 0
    style.lineBreakMode = .byClipping
    let indent = geometry.bodyX(line)
    style.firstLineHeadIndent = indent
    style.headIndent = indent
    return style
  }

  static func make(lines: [TermLine], typography: TerminalTypography, geometry: TerminalRowGeometry) -> NSAttributedString {
    let run = NSMutableAttributedString()
    for (index, line) in lines.enumerated() {
      let last = index == lines.count - 1
      let piece: NSMutableAttributedString
      if let attributed = line.attributed {
        piece = NSMutableAttributedString(attributedString: attributed)
        if !last { piece.append(NSAttributedString(string: "\n")) }
      } else {
        piece = NSMutableAttributedString(string: last ? line.text : line.text + "\n")
      }
      let whole = NSRange(location: 0, length: piece.length)
      piece.enumerateAttributes(in: whole) { attributes, range, _ in
        let intent = (attributes[.inlinePresentationIntent] as? NSNumber).map { InlinePresentationIntent(rawValue: $0.uintValue) } ?? []
        piece.addAttribute(
          .font,
          value: typography.uiFont(bold: line.bold || intent.contains(.stronglyEmphasized), italic: line.italic || intent.contains(.emphasized)),
          range: range)
      }
      piece.addAttributes(
        [.foregroundColor: TerminalPalette.uiColor(line.tone), .paragraphStyle: paragraphStyle(for: line, geometry: geometry)],
        range: whole)
      let drawn = (line.text as NSString).length
      for ink in line.inks where ink.end > ink.start && ink.end <= drawn {
        piece.addAttribute(.foregroundColor, value: ink.ink.uiColor, range: NSRange(location: ink.start, length: ink.end - ink.start))
      }
      if line.mark.overText, drawn > 0 {
        piece.addAttribute(.foregroundColor, value: UIColor.clear, range: (line.text as NSString).rangeOfComposedCharacterSequence(at: 0))
      }
      run.append(piece)
    }
    return run
  }
}

extension TerminalRowCell {
  final class BackdropView: UIView {
    private var lines: [TermLine] = []
    private var geometry: TerminalRowGeometry?

    override init(frame: CGRect) {
      super.init(frame: frame)
      isOpaque = false
      backgroundColor = .clear
      isUserInteractionEnabled = false
      contentMode = .redraw
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func set(lines: [TermLine], geometry: TerminalRowGeometry) {
      self.lines = lines
      self.geometry = geometry
      setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
      guard let geometry, let context = UIGraphicsGetCurrentContext() else { return }
      for (index, line) in lines.enumerated() {
        let box = geometry.lineRect(index, width: bounds.width)
        guard box.intersects(rect) else { continue }
        if line.band != .none {
          let band = line.band == .user ? line.hue.map { IdentityColor.ui($0, .band) } : nil
          context.setFillColor((band ?? TerminalPalette.uiBand(line.band)).resolvedColor(with: traitCollection).cgColor)
          context.fill(box)
        }
        if line.inOpen {
          context.setFillColor(TerminalPalette.uiOpenWash.cgColor)
          context.fill(box)
        }
        if line.band == .none && !line.inOpen && line.press != nil {
          context.setFillColor(TerminalPalette.uiPressable.cgColor)
          context.fill(box)
        }
        if line.nested {
          context.setFillColor(TerminalPalette.uiNestedRule.cgColor)
          context.fill(CGRect(x: geometry.bleed, y: box.minY, width: 1, height: box.height))
        }
      }
    }
  }

  final class GutterView: UIView {
    var handle: UInt64 = 0
    private var lines: [TermLine] = []
    private var geometry: TerminalRowGeometry?
    private var typography: TerminalTypography?

    override init(frame: CGRect) {
      super.init(frame: frame)
      isOpaque = false
      backgroundColor = .clear
      isUserInteractionEnabled = false
      contentMode = .redraw
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func set(lines: [TermLine], typography: TerminalTypography, geometry: TerminalRowGeometry) {
      self.lines = lines
      self.typography = typography
      self.geometry = geometry
      setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
      guard let geometry, let typography, let context = UIGraphicsGetCurrentContext() else { return }
      let style = NSMutableParagraphStyle()
      style.minimumLineHeight = geometry.metrics.line
      style.maximumLineHeight = geometry.metrics.line
      style.lineBreakMode = .byClipping
      // A footer's seal stands where the marks do, in the middle of the gutter box.
      let centred = style.mutableCopy() as! NSMutableParagraphStyle
      centred.alignment = .center
      for (index, line) in lines.enumerated() {
        let box = geometry.lineRect(index, width: bounds.width)
        guard box.intersects(rect) else { continue }
        if let elapsed = LiveTool.elapsedText(line, now: Date().timeIntervalSince1970 * 1000) {
          (elapsed as NSString).draw(
            in: CGRect(
              x: geometry.bodyX(line) + CGFloat(LiveTool.elapsedColumn(line)) * geometry.metrics.cell,
              y: box.minY, width: bounds.width, height: box.height),
            withAttributes: [.font: typography.uiFont, .foregroundColor: TerminalPalette.uiColor(.faint), .paragraphStyle: style])
        }
        let slot = CGRect(x: geometry.gutterX(line), y: box.minY, width: CGFloat(line.columns) * geometry.metrics.cell, height: box.height)
        let time = Date.timeIntervalSinceReferenceDate
        let still = UIAccessibility.isReduceMotionEnabled
        for ink in line.inks {
          guard case .face(let hue, let key) = ink.ink else { continue }
          let text = line.text as NSString
          let before = text.substring(to: min(ink.start, text.length)).reduce(0) { $0 + TerminalCells.clusterCells($1) }
          let name = text.substring(with: NSRange(location: ink.start, length: max(0, min(ink.end, text.length) - ink.start)))
          let side = min(SpeakerFace.mini, box.height)
          let x = geometry.bodyX(line) + CGFloat(before - 2) * geometry.metrics.cell + (2 * geometry.metrics.cell - side) / 2
          let mini = CGRect(x: x, y: box.midY - side / 2, width: side, height: side)
          if !RobotFace.draw(handle: handle, key: key, in: mini, context: context) {
            SpeakerFace.drawPerson(handle: handle, key: key, initial: SpeakerFace.initial(of: name), hue: hue, in: mini, context: context)
          }
        }
        if line.mark.overText {
          let side = max(8, typography.fontSize - 1)
          let cell = CGRect(x: geometry.bodyX(line), y: box.minY, width: geometry.metrics.cell, height: box.height)
          RowMarkArt.draw(
            line.mark, in: CGRect(x: cell.midX - side / 2, y: cell.midY - side / 2, width: side, height: side),
            color: TerminalPalette.uiColor(line.tone), context: context, time: time, still: still)
        }
        if !line.face.isEmpty {
          let side = SpeakerFace.size
          let hue = line.inks.lazy.compactMap { $0.ink.hue }.first ?? line.hue ?? 128
          let face = CGRect(x: slot.midX - side / 2, y: slot.midY - side / 2, width: side, height: side)
          if !RobotFace.draw(handle: handle, key: line.face, in: face, context: context) {
            SpeakerFace.drawPerson(handle: handle, key: line.face, initial: SpeakerFace.initial(of: line.text), hue: hue, in: face, context: context)
          }
          continue
        }
        // A todo line's own gutter glyph is the result elbow.
        let mark = line.mark.overText ? (line.gutter.isEmpty ? TermMark.none : .result) : line.mark
        if mark != .none {
          let side = max(8, typography.fontSize - 1)
          RowMarkArt.draw(
            mark, in: CGRect(x: slot.midX - side / 2, y: slot.midY - side / 2, width: side, height: side),
            color: TerminalPalette.uiColor(line.gutterTone), context: context, time: time, still: still)
          continue
        }
        let glyph = line.pulsing ? Self.pulseFrame() : line.gutter
        guard !glyph.isEmpty else { continue }
        let tone = line.pulsing ? TermTone.mark : line.gutterTone
        (glyph as NSString).draw(
          in: CGRect(x: geometry.gutterX(line), y: box.minY, width: CGFloat(line.columns) * geometry.metrics.cell, height: box.height),
          withAttributes: [
            .font: typography.uiFont, .foregroundColor: TerminalPalette.uiColor(tone),
            .paragraphStyle: line.role == .footer ? centred : style,
          ])
      }
    }

    // Off the wall clock, so every pulsing row is on the same frame however long ago it mounted.
    static func pulseFrame() -> String {
      guard !UIAccessibility.isReduceMotionEnabled else { return TermGlyph.pulseRest }
      let step = Int(Date.timeIntervalSinceReferenceDate / TermGlyph.pulseInterval)
      return TermGlyph.pulseFrames[step % TermGlyph.pulseFrames.count]
    }
  }

  // The planned box: its placeholder words on the first line until the picture arrives, then the picture fitted in.
  // The box keeps its height whatever the fetch answers, so a row never reflows.
  final class ImageBoxView: UIView {
    let box: TermImageBox
    let lineIndex: Int
    private let label = UILabel()
    private let picture = UIImageView()
    private let lineHeight: CGFloat

    init(box: TermImageBox, lineIndex: Int, typography: TerminalTypography, lineHeight: CGFloat) {
      self.box = box
      self.lineIndex = lineIndex
      self.lineHeight = lineHeight
      super.init(frame: .zero)
      isUserInteractionEnabled = false
      backgroundColor = TerminalPalette.uiBand(.output)
      clipsToBounds = true
      label.font = typography.uiFont
      label.textColor = TerminalPalette.uiColor(.faint)
      label.numberOfLines = 1
      addSubview(label)
      picture.contentMode = .scaleAspectFit
      picture.isHidden = true
      addSubview(picture)
      render(TranscriptImages.shared.state(for: box))
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func load(handle: UInt64) {
      TranscriptImages.shared.load(box, handle: handle) { [weak self] state in
        self?.render(state)
      }
    }

    private func render(_ state: TerminalImageState) {
      switch state {
      case .placeholder:
        label.text = box.placeholder ?? TermImage.placeholder(bytes: box.bytes)
        picture.image = nil
        picture.isHidden = true
      case .loaded(let image):
        label.text = nil
        picture.image = image
        picture.isHidden = false
      case .failed:
        label.text = TermImage.unavailable
        picture.image = nil
        picture.isHidden = true
      }
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      label.frame = CGRect(x: 0, y: 0, width: bounds.width, height: lineHeight)
      picture.frame = bounds
    }
  }

  final class BodyTextView: UITextView {
    override init(frame: CGRect, textContainer: NSTextContainer?) {
      super.init(frame: frame, textContainer: textContainer)
      isEditable = false
      isSelectable = false
      isScrollEnabled = false
      backgroundColor = .clear
      textContainerInset = .zero
      self.textContainer.lineFragmentPadding = 0
      self.textContainer.maximumNumberOfLines = 0
      self.textContainer.lineBreakMode = .byClipping
      adjustsFontForContentSizeCategory = false
      dataDetectorTypes = []
      isFindInteractionEnabled = false
      clipsToBounds = true
      contentInsetAdjustmentBehavior = .never
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
      action == #selector(copy(_:)) || action == #selector(selectAll(_:))
    }
  }
}

extension LineInk {
  var hue: Int? {
    switch self {
    case .tone: return nil
    case .hue(let hue), .face(let hue, _): return hue
    }
  }

  var uiColor: UIColor {
    switch self {
    case .tone(let tone): return TerminalPalette.uiColor(CoreNames.tone(tone))
    case .hue(let hue), .face(let hue, _): return IdentityColor.ui(hue, .name)
    }
  }
}
