import UIKit

struct CoreHeightBook {
  private let heights: [CGFloat]
  private let offsets: [CGFloat]

  init(_ rows: [LayoutRow]) {
    var heights = [CGFloat](repeating: 0, count: rows.count)
    var offsets = [CGFloat](repeating: 0, count: rows.count + 1)
    for (index, row) in rows.enumerated() {
      heights[index] = CGFloat(row.height)
      offsets[index + 1] = offsets[index] + heights[index]
    }
    self.heights = heights
    self.offsets = offsets
  }

  var totalHeight: CGFloat { offsets.last ?? 0 }

  func height(at index: Int) -> CGFloat {
    heights.indices.contains(index) ? heights[index] : 0
  }

  func offset(at index: Int) -> CGFloat {
    guard index >= 0 else { return 0 }
    return index < offsets.count ? offsets[index] : totalHeight
  }

  func rowIndex(atOffset offset: CGFloat) -> Int {
    guard !heights.isEmpty else { return 0 }
    var low = 0
    var high = heights.count - 1
    while low < high {
      let mid = (low + high + 1) / 2
      if offsets[mid] <= offset { low = mid } else { high = mid - 1 }
    }
    return low
  }
}

struct TranscriptRevealRequest: Equatable {
  var row: Int
  var nonce: Int
}

struct CoreRows {
  var rows: [LayoutRow] = []
  var book = CoreHeightBook([])
  var promptRows: [Int] = []
  var recapRow: Int?
  var reveal: TranscriptRevealRequest?
  var startRow = 0
  var lines: [[TranscriptLine]] = []
  var layoutRevision = 0
  var linesRevision = 0

  func linesAt(_ row: Int) -> [TranscriptLine]? {
    let index = row - startRow
    return lines.indices.contains(index) ? lines[index] : nil
  }

  mutating func lay(_ layout: LayoutSnapshot) {
    rows = layout.rows
    book = CoreHeightBook(rows)
    promptRows = rows.indices.filter { rows[$0].prompt }
    recapRow = rows.firstIndex(where: \.recap)
    reveal = layout.revealRow.map { TranscriptRevealRequest(row: $0, nonce: Int(truncatingIfNeeded: layout.revealNonce)) }
    layoutRevision &+= 1
  }

  mutating func show(_ lines: TranscriptLines) {
    startRow = lines.startRow
    self.lines = lines.rows
    linesRevision &+= 1
  }
}

// Rows outside the window the core holds draw empty at their planned height until `show_rows` brings their lines.
struct CoreTranscriptContent {
  let rows: CoreRows
  let metrics: TerminalMetrics

  var count: Int { rows.rows.count }
  var book: CoreHeightBook { rows.book }
  func key(at index: Int) -> String { rows.rows[index].key }

  func sameEpoch(as other: Self) -> Bool {
    rows.layoutRevision == other.rows.layoutRevision && rows.linesRevision == other.rows.linesRevision && metrics == other.metrics
  }

  func redraws(_ index: Int, from old: Self) -> Bool {
    metrics != old.metrics || rows.rows[index] != old.rows.rows[index] || rows.linesAt(index) != old.rows.linesAt(index)
      || read(index) != old.read(index)
  }

  func read(_ index: Int) -> Bool { rows.recapRow.map { index < $0 } ?? false }
}

// Pushed once by Rust through `wd_transcript_names` before any view exists; read on the main thread only after.
enum CoreNames {
  nonisolated(unsafe) static var tones: [TermTone] = []
  nonisolated(unsafe) static var bands: [TermBand] = []
  nonisolated(unsafe) static var marks: [TermMark] = []

  static func tone(_ index: UInt8) -> TermTone { tones.indices.contains(Int(index)) ? tones[Int(index)] : .fg }
  static func band(_ index: UInt8) -> TermBand { bands.indices.contains(Int(index)) ? bands[Int(index)] : .none }
  static func mark(_ index: UInt8) -> TermMark { marks.indices.contains(Int(index)) ? marks[Int(index)] : .none }
}

extension TranscriptLine {
  // The core's run intents are Foundation's `InlinePresentationIntent` bits, which the row cell reads.
  func termLine(press index: Int?) -> TermLine {
    TermLine(
      gutter: gutter, gutterTone: CoreNames.tone(gutterTone), text: text, attributed: attributed,
      tone: CoreNames.tone(tone), columns: columns, indent: indent, band: CoreNames.band(band), bold: bold,
      italic: italic, nested: nested, pulsing: pulsing, press: pressable ? index.map(TermPress.line) : nil,
      image: image.map {
        TermImageBox(
          toolUseId: $0.toolUseId, sourceSeq: Int($0.sourceSeq), partIndex: Int($0.partIndex),
          mediaType: $0.mediaType, bytes: Int($0.bytes), lines: $0.lines,
          hostPath: $0.hostPath.isEmpty ? nil : $0.hostPath, placeholder: $0.placeholder.isEmpty ? nil : $0.placeholder)
      },
      inOpen: inOpen, elapsedSince: elapsedSince, role: role, mark: CoreNames.mark(mark), hue: hue, face: face, inks: inks)
  }

  private var attributed: NSAttributedString? {
    guard !runs.isEmpty else { return nil }
    let string = NSMutableAttributedString(string: text)
    for run in runs where run.end > run.start && run.end <= string.length {
      string.addAttribute(
        .inlinePresentationIntent, value: NSNumber(value: UInt(run.intent)),
        range: NSRange(location: run.start, length: run.end - run.start))
    }
    return string
  }
}
