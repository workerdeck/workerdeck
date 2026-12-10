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

  func pinsAfterJump(to offset: CGFloat, threshold: CGFloat, complete: Bool) -> Bool {
    complete && offset >= bottom - threshold
  }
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

  private let sticky = StickyStrip()
  private var stickyLine: (row: Int, key: String, line: TranscriptLine)?
  private var stickyAsked: String?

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
    cv.showsVerticalScrollIndicator = true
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
    addSubview(cv)
    sticky.onTap = { [weak self] in self?.goToSticky() }
    addSubview(sticky)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  @objc private func dismissKeyboard() {
    window?.endEditing(true)
  }

  // What floats over the bottom of the transcript (the composer, a prompt card, the keyboard), from the view's bottom
  // edge. The safe area under it is already in the adjusted inset, so only what stands above it is added.
  func setDock(_ height: CGFloat) {
    guard height != dock else { return }
    let keyboard = abs(height - dock) > 100
    dock = height
    if keyboard, window != nil, !UIAccessibility.isReduceMotionEnabled {
      UIView.animate(withDuration: 0.25, delay: 0, options: [.curveEaseOut, .beginFromCurrentState]) { self.applyDock() }
    } else {
      applyDock()
    }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    applyDock()
  }

  private func applyDock() {
    let above = max(0, dock - safeAreaInsets.bottom)
    let bottom = typography.line + above
    guard collectionView.contentInset.bottom != bottom else { return }
    collectionView.contentInset.bottom = bottom
    collectionView.verticalScrollIndicatorInsets.bottom = above
  }

  func setSession(_ handle: UInt64) {
    guard handle != self.handle else { return }
    self.handle = handle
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
    guard rows.rows.indices.contains(row), let line = snapshot.rows.first?.first else { return }
    stickyLine = (row, rows.rows[row].key, line)
    updateSticky()
  }

  private func updateSticky() {
    guard let metrics, let book, count > 0 else {
      sticky.isHidden = true
      return
    }
    let cv = collectionView
    let lineHeight = metrics.line
    let all = rows.rows
    let edge = cv.adjustedContentInset.top - cv.contentInset.top
    let top = cv.contentOffset.y + edge
    let pin = StickyPrompt.resolve(
      promptRows: rows.promptRows,
      contentTop: { book.offset(at: $0) + (all[$0].gapAbove ? lineHeight : 0) },
      top: top, strip: lineHeight + StickyStrip.rule)
    guard let pin else {
      sticky.isHidden = true
      return
    }
    let key = all[pin.row].key
    let line: TranscriptLine? =
      rows.linesAt(pin.row)?.first ?? stickyLine.flatMap { $0.key == key ? $0.line : nil }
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
  }

  private func reportMetrics(width: CGFloat) {
    guard handle != 0 else { return }
    let measured = typography.metrics(width: width - 2 * bleed)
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
    guard let book, index >= 0, index < count else { return }
    let cv = collectionView
    let geometry = geometry()
    let visible = cv.bounds.height - geometry.insetTop - geometry.insetBottom
    let top = book.offset(at: index)
    let height = book.height(at: index)
    let contentY: CGFloat
    switch anchor {
    case .top: contentY = top
    case .center: contentY = top + (height - visible) / 2
    case .bottom: contentY = top + height - visible
    }
    let target = geometry.clamped(contentY - geometry.insetTop)
    pinned = geometry.pinsAfterJump(to: target, threshold: repinThreshold, complete: true)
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
      })
    return row
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    if scrollView.isTracking || scrollView.isDragging || scrollView.isDecelerating {
      pinned = distanceFromBottom() <= repinThreshold
    }
    reportVisibleRows()
    updateSticky()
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
