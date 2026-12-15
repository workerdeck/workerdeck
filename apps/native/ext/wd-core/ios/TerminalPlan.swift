import Foundation

// What a row draws, line by line, as the Rust core planned it: a row's height is `lines.count × metrics.line`.

struct TerminalMetrics: Equatable, Sendable {
  var cell: CGFloat
  var line: CGFloat
  var width: CGFloat
  var fontSize: CGFloat
}

enum TermTone: String, Equatable, Sendable {
  case fg, bright, dim, faint, mark, blue, green, red, yellow, magenta
  case peer
  case diffAdd, diffRemove, diffContext, diffNumber
}

enum TermBand: String, Equatable, Sendable {
  case none
  case user
  case output
  case diffAdd
  case diffRemove
}

struct TermLine: Equatable {
  var gutter: String = ""
  var gutterTone: TermTone = .dim
  var text: String
  var attributed: NSAttributedString?
  var tone: TermTone = .fg
  var columns: Int = 2
  var indent: Int = 0
  var band: TermBand = .none
  var bold = false
  var italic = false
  var nested = false
  var pulsing = false
  var press: TermPress?
  var image: TermImageBox?
  var inOpen = false
  var elapsedSince: Double?
  var role: LineRole = .body
  var mark: TermMark = .none
  var hue: Int?
  var face = ""
  var inks: [InkRun] = []
}

// A press on a line: the core recovers what it means from the row and this line index (`press_line`).
enum TermPress: Equatable, Sendable {
  case line(Int)
}

struct TermImageBox: Equatable, Sendable {
  var toolUseId: String
  var sourceSeq: Int
  var partIndex: Int
  var mediaType: String
  var bytes: Int
  var lines: Int
  var hostPath: String?
  var placeholder: String?

  var key: String {
    hostPath.map { "host/\(toolUseId)/\($0)" } ?? "\(sourceSeq)/\(toolUseId)/\(partIndex)"
  }
}

enum TermImage {
  static func placeholder(bytes: Int) -> String {
    "image · \(TermFmt.bytes(bytes))"
  }

  static let unavailable = "image unavailable"
}

enum TermGlyph {
  static let pulseFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
  static let pulseRest = "⠿"
  static let pulseInterval: TimeInterval = 0.09
}

enum TerminalCells {
  private static let wideRanges: [ClosedRange<UInt32>] = [
    0x1100...0x115F, 0x2E80...0x303E, 0x3041...0x33FF, 0x3400...0x4DBF,
    0x4E00...0x9FFF, 0xA000...0xA4CF, 0xAC00...0xD7A3, 0xF900...0xFAFF,
    0xFE30...0xFE4F, 0xFF00...0xFF60, 0xFFE0...0xFFE6, 0x20000...0x3FFFD,
  ]

  static func clusterCells(_ cluster: Character) -> Int {
    if cluster.unicodeScalars.contains(where: { $0.value == 0x200D || $0.value == 0xFE0F }) { return 2 }
    guard let first = cluster.unicodeScalars.first else { return 0 }
    if first.properties.isEmojiPresentation { return 2 }
    if wideRanges.contains(where: { $0.contains(first.value) }) { return 2 }
    return first.value < 0x20 ? 0 : 1
  }
}

enum TermFmt {
  static func duration(ms: Double) -> String {
    if ms < 1000 { return "\(Int(ms.rounded()))ms" }
    let seconds = ms / 1000
    if seconds < 60 { return String(format: "%.1fs", seconds) }
    let minutes = Int(seconds / 60)
    return "\(minutes)m \(Int((seconds.truncatingRemainder(dividingBy: 60)).rounded()))s"
  }

  static func bytes(_ count: Int) -> String {
    let value = Double(count)
    if value >= 1024 * 1024 { return String(format: "%.1f MB", value / (1024 * 1024)) }
    if value >= 1024 { return String(format: "%.1f KB", value / 1024) }
    return "\(count) B"
  }
}

enum LiveTool {
  static let elapsedAfterMs: Double = 5000

  static func elapsedLabel(startedAt: Double?, now: Double) -> String? {
    guard let startedAt, now - startedAt >= elapsedAfterMs else { return nil }
    return TermFmt.duration(ms: ((now - startedAt) / 1000).rounded(.down) * 1000)
  }

  // The cell the elapsed label starts at on its line: after the drawn text, hanging spaces excluded.
  static func elapsedColumn(_ line: TermLine) -> Int {
    var text = Substring(line.text)
    while text.last == " " { text = text.dropLast() }
    return text.reduce(0) { $0 + TerminalCells.clusterCells($1) }
  }

  static func elapsedText(_ line: TermLine, now: Double) -> String? {
    guard let label = elapsedLabel(startedAt: line.elapsedSince, now: now) else { return nil }
    return elapsedColumn(line) == 0 ? label : " · \(label)"
  }
}
