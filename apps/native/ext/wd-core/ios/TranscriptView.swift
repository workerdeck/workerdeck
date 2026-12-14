import UIKit

@_silgen_name("wd_transcript_metrics")
func wdTranscriptMetrics(_ handle: UInt64, _ cell: Double, _ line: Double, _ width: Double, _ fontSize: Double)

@_silgen_name("wd_transcript_visible")
func wdTranscriptVisible(_ handle: UInt64, _ first: Int32, _ last: Int32)

@_silgen_name("wd_transcript_press")
func wdTranscriptPress(_ handle: UInt64, _ row: Int32, _ line: Int32)

enum TranscriptRowAnchor {
  case top
  case center
  case bottom
}

// A scroll view's vertical range in content-offset space: `top` shows the first point of content under the top
// inset, `bottom` the last point above the bottom inset, or `top` again when the content is shorter than the frame.
struct TranscriptScrollGeometry: Equatable {
  var contentHeight: CGFloat
  var frameHeight: CGFloat
  var insetTop: CGFloat
  var insetBottom: CGFloat

  var top: CGFloat { -insetTop }

  var bottom: CGFloat { max(top, contentHeight + insetBottom - frameHeight) }

  func clamped(_ offset: CGFloat) -> CGFloat { min(max(offset, top), bottom) }

}

// Every frame comes from the core's row heights: never estimated, never self-sized.
final class TranscriptCollectionLayout: UICollectionViewLayout {
  private(set) var book: CoreHeightBook?
  private(set) var rowCount = 0
  private var width: CGFloat = 0

  func setBook(_ book: CoreHeightBook?, rowCount: Int) {
    self.book = book
    self.rowCount = rowCount
    invalidateLayout()
  }

  override func prepare() {
    guard let cv = collectionView else { return }
    width = cv.bounds.inset(by: cv.adjustedContentInset).width
  }

  override var collectionViewContentSize: CGSize {
    CGSize(width: width, height: book?.totalHeight ?? 0)
  }

  override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
    guard let book, indexPath.item >= 0, indexPath.item < rowCount else { return nil }
    let attributes = UICollectionViewLayoutAttributes(forCellWith: indexPath)
    attributes.frame = CGRect(x: 0, y: book.offset(at: indexPath.item), width: width, height: book.height(at: indexPath.item))
    return attributes
  }

  override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
    guard let book, rowCount > 0 else { return nil }
    var index = min(max(book.rowIndex(atOffset: rect.minY), 0), rowCount - 1)
    while index > 0, book.offset(at: index) > rect.minY { index -= 1 }
    var attributes: [UICollectionViewLayoutAttributes] = []
    while index < rowCount, book.offset(at: index) < rect.maxY {
      if let item = layoutAttributesForItem(at: IndexPath(item: index, section: 0)), item.frame.maxY > rect.minY {
        attributes.append(item)
      }
      index += 1
    }
    return attributes
  }

  override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
    guard let cv = collectionView else { return false }
    return newBounds.width != cv.bounds.width
  }
}

// Both hooks: the keyboard and insets arrive as `adjustedContentInsetDidChange` with bounds untouched, a rotation as a
// bounds change in `layoutSubviews`.
final class TranscriptCollectionView: UICollectionView {
  var onGeometryChange: (() -> Void)?

  override func layoutSubviews() {
    super.layoutSubviews()
    onGeometryChange?()
  }

  override func adjustedContentInsetDidChange() {
    super.adjustedContentInsetDidChange()
    onGeometryChange?()
  }
}

private let transcriptRowReuseIdentifier = "term-row"

// Pinned, every epoch ends at the bottom; escaped, the row under the top edge is anchored by key across the epoch.
// Only user scrolls move the pin, so our own offset writes never read as an escape.
final class TranscriptHostView: UIView, UICollectionViewDataSource, UICollectionViewDelegate {
  private var handle: UInt64 = 0
  var binding: UInt64 = 0
  private(set) var sinkEpoch: UInt64 = 0
  private let typography = TerminalTypography.session
  private let layout = TranscriptCollectionLayout()
  private let collectionView: TranscriptCollectionView

  private var rows = CoreRows()
  private var metrics: TerminalMetrics?
  private var content: CoreTranscriptContent?
  private var count: Int { content?.count ?? 0 }
  private var book: CoreHeightBook? { content?.book }
  private var keys: [String] = []
  private var shownRows: (Int, Int)?
  private var revealedNonce: Int?

  private var pinned = true
  private let repinThreshold: CGFloat = 44
  private var lastWidth: CGFloat = 0
  private var lastViewport: CGFloat = 0

  private var bleed: CGFloat { typography.cell }

  private var dock: CGFloat = 0
  private var keyboardFrame: CGRect?

  private let sticky = StickyStrip()
  private var stickyLine: (row: Int, key: String, line: TranscriptLine, lead: Int)?
  private var stickyAsked: String?

  private let scrubber = ScrubberRail()
  private let peek = ScrubberPeek()
  // What the core was asked to place the rail for, and what its last answer said it placed it for: rail height, viewport.
  private var railAsked: (CGFloat, CGFloat)?
  private var railAnswered: (CGFloat, CGFloat)?
  private var probe: UInt64 = 0
  private var railTouching = false
  private var railDragging = false
  private var railTapping = false
  private var railStart: CGFloat = 0
  private var railFinger = CGPoint.zero
  private let rowMenu = TranscriptRowMenu()

  init() {
    collectionView = TranscriptCollectionView(frame: .zero, collectionViewLayout: layout)
    super.init(frame: .zero)
    backgroundColor = .systemBackground
    let cv = collectionView
    cv.frame = bounds
    cv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    cv.backgroundColor = .clear
    cv.contentInsetAdjustmentBehavior = .automatic
    cv.keyboardDismissMode = .interactive
    cv.alwaysBounceVertical = true
    cv.showsHorizontalScrollIndicator = false
    cv.showsVerticalScrollIndicator = false
    cv.isPrefetchingEnabled = true
    // A cell must never invalidate its own size: every frame comes from the book.
    cv.selfSizingInvalidation = .disabled
    cv.allowsSelection = false
    cv.contentInset = UIEdgeInsets(top: typography.line, left: 0, bottom: typography.line, right: 0)
    cv.register(TerminalRowCell.self, forCellWithReuseIdentifier: transcriptRowReuseIdentifier)
    cv.dataSource = self
    cv.delegate = self
    cv.onGeometryChange = { [weak self] in self?.geometryChanged() }
    let tap = UITapGestureRecognizer(target: self, action: #selector(dismissKeyboard))
    tap.cancelsTouchesInView = false
    cv.addGestureRecognizer(tap)
    // A terminal ends at a hard edge under the status line: no fade over the pinned prompt.
    // `#available` needs compiler-rt's `__isPlatformVersionAtLeast`, which the nsh link lacks: ask the runtime instead.
    if cv.responds(to: NSSelectorFromString("topEdgeEffect")), let edge = cv.value(forKey: "topEdgeEffect") as? NSObject {
      edge.setValue(true, forKey: "hidden")
    }
    NotificationCenter.default.addObserver(
      self, selector: #selector(keyboardChanged(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
    addSubview(cv)
    sticky.onTap = { [weak self] in self?.goToSticky() }
    addSubview(sticky)
    scrubber.onTouch = { [weak self] phase, point in self?.railTouch(phase, point) }
    addSubview(scrubber)
    addSubview(peek)
    rowMenu.install(on: cv)
    rowMenu.onSelectText = { [weak self] press in self?.selectText(press) }
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  @objc private func dismissKeyboard() {
    window?.endEditing(true)
  }

  // What the app floats over the bottom of the transcript (the composer, a prompt card), from the view's bottom edge
  // or from the keyboard's top while it is up.
  func setDock(_ height: CGFloat) {
    guard height != dock else { return }
    dock = height
    applyDock()
  }

  @objc private func keyboardChanged(_ note: Notification) {
    guard let end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else { return }
    keyboardFrame = end
    let duration = (note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0.25
    let curve = (note.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? NSNumber)?.uintValue ?? 7
    guard window != nil, duration > 0, !UIAccessibility.isReduceMotionEnabled else {
      applyDock()
      return
    }
    let options: UIView.AnimationOptions = [UIView.AnimationOptions(rawValue: curve << 16), .beginFromCurrentState]
    UIView.animate(withDuration: duration, delay: 0, options: options) { self.applyDock() }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    applyDock()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    applyDock()
  }

  // The keyboard's part of the view, measured, not assumed: zero while it is down or the view is off screen.
  private func keyboardOverlap() -> CGFloat {
    guard let window, let frame = keyboardFrame else { return 0 }
    let top = convert(frame, from: window.screen.coordinateSpace).minY
    return min(bounds.height, max(0, bounds.maxY - top))
  }

  // The last row rests one line above whatever covers the bottom. UIKit adds its own share to the adjusted inset (the
  // safe area); that share is read back, so the two never count the same points twice.
  private func applyDock() {
    let cv = collectionView
    let system = cv.adjustedContentInset.bottom - cv.contentInset.bottom
    let covered = dock + keyboardOverlap()
    let bottom = typography.line + max(0, covered - system)
    guard cv.contentInset.bottom != bottom else { return }
    cv.contentInset.bottom = bottom
    cv.verticalScrollIndicatorInsets.bottom = max(0, covered - system)
    updateRail()
  }

  func setSession(_ handle: UInt64) {
    guard handle != self.handle else { return }
    self.handle = handle
    sinkEpoch &+= 1
    rowMenu.handle = handle
    rowMenu.reset()
    rows = CoreRows()
    metrics = nil
    content = nil
    keys = []
    shownRows = nil
    revealedNonce = nil
    pinned = true
    stickyLine = nil
    stickyAsked = nil
    sticky.isHidden = true
    railAnswered = nil
    dropRail()
    layout.setBook(nil, rowCount: 0)
    collectionView.reloadData()
    if lastWidth > 0 { reportMetrics(width: lastWidth) }
  }

  func lay(_ snapshot: LayoutSnapshot) {
    rows.lay(snapshot)
    refresh()
  }

  func show(_ snapshot: TranscriptLines) {
    rows.show(snapshot)
    refresh()
  }

  // A pinned prompt's first line read on its own, for a row outside the held window.
  func pinned(_ snapshot: TranscriptLines) {
    let row = snapshot.startRow
    guard rows.rows.indices.contains(row), let lines = snapshot.rows.first, let line = Self.promptLine(lines) else { return }
    stickyLine = (row, rows.rows[row].key, line, Self.promptLead(lines))
    updateSticky()
  }

  // Under the speaker lane a prompt row opens with its name line: the pinned copy is the prompt itself.
  private static func promptLead(_ lines: [TranscriptLine]) -> Int {
    lines.firstIndex { $0.role == .body } ?? 0
  }

  private static func promptLine(_ lines: [TranscriptLine]) -> TranscriptLine? {
    lines.isEmpty ? nil : lines[promptLead(lines)]
  }

  // Where the pinned strip sits and what it measures from: the system's share of the top inset, without the one
  // line of breathing room this view adds. A jump to a row's top lands its first line exactly here.
  private var stickyEdge: CGFloat {
    collectionView.adjustedContentInset.top - collectionView.contentInset.top
  }

  private func contentTop(_ row: Int, book: CoreHeightBook, line: CGFloat) -> CGFloat {
    book.offset(at: row) + (rows.rows[row].gapAbove ? line : 0)
  }

  private func updateSticky() {
    guard let metrics, let book, count > 0 else {
      sticky.isHidden = true
      return
    }
    let cv = collectionView
    let lineHeight = metrics.line
    let all = rows.rows
    let edge = stickyEdge
    let top = cv.contentOffset.y + edge
    let lead: (Int) -> Int = { row in
      if let lines = self.rows.linesAt(row) { return Self.promptLead(lines) }
      return self.stickyLine.flatMap { $0.key == all[row].key ? $0.lead : nil } ?? 0
    }
    let pin = StickyPrompt.resolve(
      promptRows: rows.promptRows,
      contentTop: { self.contentTop($0, book: book, line: lineHeight) },
      bodyTop: { self.contentTop($0, book: book, line: lineHeight) + CGFloat(lead($0)) * lineHeight },
      top: top, strip: lineHeight + StickyStrip.rule)
    guard let pin else {
      sticky.isHidden = true
      return
    }
    let key = all[pin.row].key
    let line: TranscriptLine? =
      rows.linesAt(pin.row).flatMap(Self.promptLine) ?? stickyLine.flatMap { $0.key == key ? $0.line : nil }
    guard let line else {
      sticky.isHidden = true
      if stickyAsked != key, handle != 0 {
        stickyAsked = key
        wdTranscriptPin(handle, Int32(clamping: pin.row))
      }
      return
    }
    sticky.frame = CGRect(x: 0, y: edge, width: bounds.width, height: lineHeight + StickyStrip.rule)
    sticky.show(line.termLine(press: nil), typography: typography, metrics: metrics, bleed: bleed, offset: pin.offset)
    sticky.tag = pin.row
  }

  // The rail spans what is seen of the transcript: from the pinned strip's edge to whatever covers the bottom.
  private func railFrame() -> CGRect {
    let cv = collectionView
    let top = stickyEdge
    let bottom = bounds.height - max(0, cv.adjustedContentInset.bottom - typography.line)
    return CGRect(x: bounds.width - ScrubberRail.reach, y: top, width: ScrubberRail.reach, height: max(0, bottom - top))
  }

  private func railViewport() -> CGFloat {
    let inset = collectionView.adjustedContentInset
    return max(1, collectionView.bounds.height - inset.top - inset.bottom)
  }

  private func updateRail() {
    let frame = railFrame()
    if scrubber.frame != frame { scrubber.frame = frame }
    guard handle != 0, binding != 0, let book, count > 0, frame.height > 0 else { return dropRail() }
    let viewport = railViewport()
    if railAsked.map({ $0 != (frame.height, viewport) }) ?? true {
      dropRail()
      railAsked = (frame.height, viewport)
      wdTranscriptRailSize(handle, binding, Double(frame.height), Double(viewport))
    }
    let offset = max(0, collectionView.contentOffset.y + collectionView.adjustedContentInset.top)
    var top = 0.0
    let height = wdTranscriptRailBand(Double(frame.height), Double(book.totalHeight), Double(viewport), Double(offset), &top)
    scrubber.band = (CGFloat(top), CGFloat(height))
  }

  // The marks are placed for one rail height and one viewport: a change of either, or a rail with nothing to span,
  // takes them, the band, the touch and the peek away until the core answers for the new size.
  private func dropRail() {
    railAsked = nil
    if scrubber.rail != nil { scrubber.rail = nil }
    scrubber.band = nil
    cancelRail()
  }

  func railSized(_ rail: CGFloat, _ viewport: CGFloat) {
    railAnswered = (rail, viewport)
  }

  func rail(_ snapshot: RailSnapshot) {
    guard let railAsked, let railAnswered, railAsked == railAnswered else { return }
    scrubber.rail = snapshot
  }

  func menu(_ spec: RowMenuSpec) {
    rowMenu.answered(spec)
  }

  private func selectText(_ press: RowPress) {
    guard keys.indices.contains(press.row), keys[press.row] == press.key,
      let cell = collectionView.cellForItem(at: IndexPath(item: press.row, section: 0)) as? TerminalRowCell
    else { return }
    cell.beginSelecting(at: press.inRow)
  }

  func railHit(_ hit: RailHit) {
    guard hit.token == probe else { return }
    if railTapping {
      railTapping = false
      if hit.row == -1 {
        pinned = true
        pinToBottom()
      } else if hit.row >= 0, hit.row < count {
        jump(to: hit.row, anchor: .top, animated: false)
      } else {
        scrub(railFinger.y)
      }
    } else if railTouching {
      guard hit.row != -2 else { return peek.hide() }
      let strip = CGRect(
        x: scrubber.frame.maxX - ScrubberRail.width, y: scrubber.frame.minY, width: ScrubberRail.width,
        height: scrubber.frame.height)
      peek.show(hit, font: typography.uiFont, strip: strip, finger: railFinger.y)
    }
  }

  // The point under the finger, centred.
  private func scrub(_ y: CGFloat) {
    guard let book, scrubber.bounds.height > 0 else { return }
    let cv = collectionView
    let geometry = geometry()
    let offset = wdTranscriptScrubOffset(Double(y / scrubber.bounds.height), Double(book.totalHeight), Double(railViewport()))
    let target = geometry.clamped(CGFloat(offset) - geometry.insetTop)
    pinned = target >= geometry.bottom
    cv.contentOffset.y = target
  }

  // A new token makes every answer still on its way stale.
  private func cancelRail() {
    probe &+= 1
    railTouching = false
    railDragging = false
    railTapping = false
    peek.hide()
  }

  private func railTouch(_ phase: ScrubberRail.Phase, _ point: CGPoint) {
    if phase == .began {
      cancelRail()
      guard handle != 0, count > 0, scrubber.ready else { return }
      let cv = collectionView
      cv.setContentOffset(cv.contentOffset, animated: false)
      railTouching = true
      railStart = point.y
    }
    guard railTouching else { return }
    if phase == .cancelled { return cancelRail() }
    if abs(point.y - railStart) >= 3 { railDragging = true }
    if railDragging { scrub(point.y) }
    if phase == .ended {
      railTouching = false
      peek.hide()
      if railDragging { return cancelRail() }
      railTapping = true
    } else if phase == .moved, abs(point.y - railFinger.y) < 2, abs(point.x - railFinger.x) < 1 {
      return
    }
    railFinger = point
    probe &+= 1
    wdTranscriptRailHit(
      handle, binding, probe, Double(point.x - (ScrubberRail.reach - ScrubberRail.width)), Double(point.y),
      Double(ScrubberRail.width), Double(ScrubberRail.slop))
  }

  private func goToSticky() {
    guard !sticky.isHidden else { return }
    jump(to: sticky.tag, anchor: .top, animated: true)
  }

  private func refresh() {
    guard let metrics else { return }
    apply(CoreTranscriptContent(rows: rows, metrics: metrics))
    reveal(rows.reveal)
  }

  private func apply(_ newContent: CoreTranscriptContent) {
    if let content, newContent.sameEpoch(as: content) { return }
    let cv = collectionView
    let old = content
    let oldKeys = keys
    let wasPinned = pinned
    let anchor = wasPinned ? nil : old.flatMap { captureAnchor(old: $0) }

    content = newContent
    let newKeys = (0..<newContent.count).map(newContent.key(at:))
    keys = newKeys
    rowMenu.reshaped(newKeys)
    layout.setBook(newContent.book, rowCount: newContent.count)

    UIView.performWithoutAnimation {
      if cv.window == nil {
        cv.reloadData()
      } else if newKeys == oldKeys {
        reconfigureVisible(old: old)
      } else if newKeys.count > oldKeys.count, newKeys.starts(with: oldKeys) {
        let inserted = (oldKeys.count..<newKeys.count).map { IndexPath(item: $0, section: 0) }
        cv.performBatchUpdates { cv.insertItems(at: inserted) }
        reconfigureVisible(old: old)
      } else {
        // Structural reshapes reload rather than batch-diff: move/delete arithmetic is a classic crash source here.
        cv.reloadData()
      }

      // Written before forcing layout and from the book, not the stale `contentSize`, so cells mount in place.
      if wasPinned {
        if !cv.isTracking { pinToBottom() }
      } else if let anchor {
        restoreAnchor(anchor)
      } else {
        cv.contentOffset.y = geometry().clamped(cv.contentOffset.y)
      }
      cv.layoutIfNeeded()
    }
    reportVisibleRows()
    updateSticky()
    updateRail()
  }

  // A face of the speaker lane's cast changed (`cast::generation`): the gutters on screen draw theirs again.
  func facesChanged() {
    for case let cell as TerminalRowCell in collectionView.visibleCells {
      cell.redrawFaces()
    }
  }

  private func reconfigureVisible(old: CoreTranscriptContent?) {
    guard let content, let old else { return }
    let paths = collectionView.indexPathsForVisibleItems.filter { path in
      guard path.item < content.count, path.item < old.count else { return false }
      return content.redraws(path.item, from: old)
    }
    guard !paths.isEmpty else { return }
    collectionView.reconfigureItems(at: paths)
  }

  private struct Anchor {
    var key: String
    var within: CGFloat
    var nearIndex: Int
  }

  private func captureAnchor(old: CoreTranscriptContent) -> Anchor? {
    let oldBook = old.book
    guard old.count > 0 else { return nil }
    let cv = collectionView
    let foldY = cv.contentOffset.y + cv.adjustedContentInset.top
    var row = min(max(oldBook.rowIndex(atOffset: foldY), 0), old.count - 1)
    while row > 0, oldBook.offset(at: row) > foldY { row -= 1 }
    while row + 1 < old.count, oldBook.offset(at: row + 1) <= foldY { row += 1 }
    return Anchor(key: old.key(at: row), within: max(0, foldY - oldBook.offset(at: row)), nearIndex: row)
  }

  private func restoreAnchor(_ anchor: Anchor) {
    let cv = collectionView
    guard let book, let index = rowIndex(forKey: anchor.key, near: anchor.nearIndex) else {
      cv.contentOffset.y = geometry().clamped(cv.contentOffset.y)
      return
    }
    let target = book.offset(at: index) + anchor.within - cv.adjustedContentInset.top
    cv.contentOffset.y = geometry().clamped(target)
  }

  // Outward from where the key last was: keys move a handful of positions per epoch.
  private func rowIndex(forKey key: String, near start: Int) -> Int? {
    let count = keys.count
    guard count > 0 else { return nil }
    let base = min(max(start, 0), count - 1)
    if keys[base] == key { return base }
    var distance = 1
    while base - distance >= 0 || base + distance < count {
      if base - distance >= 0, keys[base - distance] == key { return base - distance }
      if base + distance < count, keys[base + distance] == key { return base + distance }
      distance += 1
    }
    return nil
  }

  // One-directional: only brings an opened row's first line back when it went above the fold.
  private func reveal(_ request: TranscriptRevealRequest?) {
    guard let request, request.nonce != revealedNonce else { return }
    revealedNonce = request.nonce
    guard let book, request.row >= 0, request.row < count else { return }
    let foldY = collectionView.contentOffset.y + collectionView.adjustedContentInset.top
    guard book.offset(at: request.row) < foldY else { return }
    jump(to: request.row, anchor: .top, animated: true)
  }

  private func geometryChanged() {
    let cv = collectionView
    let inset = cv.adjustedContentInset
    let width = cv.bounds.inset(by: inset).width
    if width != lastWidth {
      lastWidth = width
      // A horizontal inset change never reaches `shouldInvalidateLayout(forBoundsChange:)`.
      layout.invalidateLayout()
      reportMetrics(width: width)
    }
    let viewport = cv.bounds.height - inset.top - inset.bottom
    if viewport != lastViewport {
      lastViewport = viewport
      // Re-pin only when already pinned, or every keyboard appearance would yank a reader who scrolled up.
      if pinned, !cv.isTracking { pinToBottom() }
    }
    reportVisibleRows()
    updateRail()
  }

  private func reportMetrics(width: CGFloat) {
    guard handle != 0 else { return }
    let measured = typography.metrics(width: width - 2 * bleed - ScrubberRail.width)
    guard measured.width > 0, measured != metrics else { return }
    metrics = measured
    wdTranscriptMetrics(handle, Double(measured.cell), Double(measured.line), Double(measured.width), Double(measured.fontSize))
  }

  private func geometry() -> TranscriptScrollGeometry {
    let inset = collectionView.adjustedContentInset
    return TranscriptScrollGeometry(
      contentHeight: book?.totalHeight ?? collectionView.contentSize.height, frameHeight: collectionView.bounds.height,
      insetTop: inset.top, insetBottom: inset.bottom)
  }

  private func distanceFromBottom() -> CGFloat {
    geometry().bottom - collectionView.contentOffset.y
  }

  // Not before the view has a size: at zero bounds "the bottom" is one viewport past the end.
  private func pinToBottom() {
    let cv = collectionView
    guard cv.bounds.height > 0 else { return }
    cv.contentOffset = CGPoint(x: cv.contentOffset.x, y: geometry().bottom)
  }

  private func settleAtBottom() {
    let cv = collectionView
    cv.setContentOffset(CGPoint(x: cv.contentOffset.x, y: geometry().bottom), animated: true)
  }

  private func reportVisibleRows() {
    guard handle != 0, let book, count > 0 else { return }
    let cv = collectionView
    let inset = cv.adjustedContentInset
    let top = cv.contentOffset.y + inset.top
    let bottom = top + max(0, cv.bounds.height - inset.top - inset.bottom)
    let first = min(max(book.rowIndex(atOffset: top), 0), count - 1)
    let last = min(max(book.rowIndex(atOffset: max(top, bottom - 1)), first), count - 1)
    guard shownRows.map({ $0 != (first, last) }) ?? true else { return }
    shownRows = (first, last)
    wdTranscriptVisible(handle, Int32(clamping: first), Int32(clamping: last))
  }

  private func jump(to index: Int, anchor: TranscriptRowAnchor, animated: Bool) {
    guard let book, let metrics, index >= 0, index < count else { return }
    let cv = collectionView
    let geometry = geometry()
    let visible = cv.bounds.height - geometry.insetTop - geometry.insetBottom
    let top = book.offset(at: index)
    let height = book.height(at: index)
    let offset: CGFloat
    switch anchor {
    case .top: offset = contentTop(index, book: book, line: metrics.line) - stickyEdge
    case .center: offset = top + (height - visible) / 2 - geometry.insetTop
    case .bottom: offset = top + height - visible - geometry.insetTop
    }
    let target = geometry.clamped(offset)
    pinned = target >= geometry.bottom
    cv.setContentOffset(CGPoint(x: cv.contentOffset.x, y: target), animated: animated)
    if !animated { reportVisibleRows() }
  }

  func numberOfSections(in collectionView: UICollectionView) -> Int { 1 }

  func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int { count }

  func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
    let cell = collectionView.dequeueReusableCell(withReuseIdentifier: transcriptRowReuseIdentifier, for: indexPath)
    guard let row = cell as? TerminalRowCell, let content else { return cell }
    let index = indexPath.item
    let handle = handle
    row.configure(
      lines: content.rows.linesAt(index)?.enumerated().map { $1.termLine(press: $0) } ?? [],
      typography: typography, metrics: content.metrics, gapAbove: content.rows.rows[index].gapAbove, bleed: bleed,
      read: content.read(index), handle: handle,
      onPress: { press in
        guard handle != 0, case .line(let line) = press else { return }
        wdTranscriptPress(handle, Int32(clamping: index), Int32(clamping: line))
      },
      onLongPress: { [weak self, weak row] point in
        guard let self, let row, self.keys.indices.contains(index) else { return }
        let press = RowPress(
          row: index, key: self.keys[index], inRow: point, inList: row.contentView.convert(point, to: self.collectionView))
        self.rowMenu.ask(press, binding: self.binding)
      })
    return row
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    if scrollView.isTracking || scrollView.isDragging || scrollView.isDecelerating {
      pinned = distanceFromBottom() <= repinThreshold
    }
    reportVisibleRows()
    updateSticky()
    updateRail()
  }

  func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
    guard !decelerate, pinned else { return }
    settleAtBottom()
  }

  func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
    guard pinned else { return }
    settleAtBottom()
  }

  func scrollViewDidScrollToTop(_ scrollView: UIScrollView) {
    pinned = false
    reportVisibleRows()
  }
}
