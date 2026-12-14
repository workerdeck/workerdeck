import Foundation

// Readers for the core's byte snapshots, layout per docs/NATIVE-CORE-SNAPSHOTS.md. Offsets the core gives in UTF-8
// bytes come back here in UTF-16 units, the ones NSString and NSRange index by.
let snapshotReaderVersion: UInt8 = 5

struct SnapshotError: Error, Equatable {
  let message: String
}

struct RailCluster: Equatable, Sendable {
  let lane: UInt8
  let tone: UInt8
  let style: UInt8
  let hue: Int
  let y: CGFloat
  let height: CGFloat
}

struct RailSnapshot: Equatable, Sendable {
  let height: CGFloat
  let clusters: [RailCluster]
}

struct RailPeekLine: Equatable, Sendable {
  let tone: UInt8
  let excerpt: Bool
  let glyph: String
  let text: String
}

// `row` is -2 for a miss, -1 for the approval at the foot, else the row under the finger.
struct RailHit: Equatable, Sendable {
  let token: UInt64
  let row: Int
  let title: String
  let lines: [RailPeekLine]
}

struct LayoutRow: Equatable, Sendable {
  let key: String
  let height: Float
  let gapAbove: Bool
  let prompt: Bool
  let recap: Bool
}

struct LayoutSnapshot: Equatable, Sendable {
  let rows: [LayoutRow]
  let revealRow: Int?
  let revealNonce: UInt64
}

struct TextRun: Equatable, Sendable {
  let start: Int
  let end: Int
  let intent: UInt8
}

enum LineInk: Equatable, Sendable {
  case tone(UInt8)
  case hue(Int)
  case face(hue: Int, key: String)
}

struct InkRun: Equatable, Sendable {
  let start: Int
  let end: Int
  let ink: LineInk
}

enum LineRole: UInt8, Sendable {
  case body, heading, footer
}

struct LineImage: Equatable, Hashable, Sendable {
  let toolUseId: String
  let sourceSeq: Int64
  let partIndex: Int64
  let mediaType: String
  let bytes: Int64
  let lines: Int
  let name: String
  let placeholder: String
  let hostPath: String
}

struct TranscriptLine: Equatable, Sendable {
  let tone: UInt8
  let gutterTone: UInt8
  let band: UInt8
  let flags: UInt8
  let indent: Int
  let columns: Int
  let gutter: String
  let text: String
  let runs: [TextRun]
  let elapsedSince: Double?
  let image: LineImage?
  let role: LineRole
  let mark: UInt8
  let hue: Int?
  let face: String
  let inks: [InkRun]

  var bold: Bool { flags & 1 != 0 }
  var italic: Bool { flags & 2 != 0 }
  var nested: Bool { flags & 4 != 0 }
  var pulsing: Bool { flags & 8 != 0 }
  var inOpen: Bool { flags & 16 != 0 }
  var pressable: Bool { flags & 32 != 0 }
}

struct TranscriptLines: Equatable, Sendable {
  let startRow: Int
  let rows: [[TranscriptLine]]
}

enum Snapshots {
  static func transcriptLayout(_ bytes: Data) throws -> LayoutSnapshot {
    var reader = SnapshotReader(bytes)
    try reader.version()
    return try reader.layout()
  }

  static func transcriptLines(_ bytes: Data) throws -> TranscriptLines {
    var reader = SnapshotReader(bytes)
    try reader.version()
    return try reader.lines()
  }

  static func rail(_ bytes: Data) throws -> RailSnapshot {
    var reader = SnapshotReader(bytes)
    try reader.version()
    return try reader.rail()
  }

  static func railHit(_ bytes: Data) throws -> RailHit {
    var reader = SnapshotReader(bytes)
    try reader.version()
    return try reader.railHit()
  }
}

private struct SnapshotReader {
  private let bytes: [UInt8]
  private var at = 0

  init(_ data: Data) { bytes = [UInt8](data) }

  mutating func version() throws {
    let found = try u8()
    guard found == snapshotReaderVersion else {
      throw SnapshotError(message: "snapshot version \(found), this reader knows \(snapshotReaderVersion)")
    }
  }

  private mutating func take(_ count: Int) throws -> ArraySlice<UInt8> {
    guard count >= 0, at + count <= bytes.count else {
      throw SnapshotError(message: "snapshot ends at \(bytes.count), wanted \(at + count)")
    }
    defer { at += count }
    return bytes[at..<at + count]
  }

  private mutating func little(_ count: Int) throws -> UInt64 {
    try take(count).reversed().reduce(0) { $0 << 8 | UInt64($1) }
  }

  mutating func u8() throws -> UInt8 { try take(1).first! }
  mutating func u16() throws -> UInt16 { UInt16(try little(2)) }
  mutating func u32() throws -> UInt32 { UInt32(try little(4)) }
  mutating func u64() throws -> UInt64 { try little(8) }
  mutating func i32() throws -> Int32 { Int32(bitPattern: try u32()) }
  mutating func f32() throws -> Float { Float(bitPattern: try u32()) }
  mutating func f64() throws -> Double { Double(bitPattern: try u64()) }
  mutating func i64() throws -> Int64 { Int64(bitPattern: try u64()) }

  mutating func str16() throws -> String { String(decoding: try take(Int(try u16())), as: UTF8.self) }

  // A count is believed only as far as the bytes left can hold records of its smallest size.
  private func bounded(_ claimed: Int, by size: Int) throws -> Int {
    guard claimed <= (bytes.count - at) / size else {
      throw SnapshotError(message: "snapshot claims \(claimed) records in \(bytes.count - at) bytes")
    }
    return claimed
  }

  mutating func rail() throws -> RailSnapshot {
    let height = CGFloat(try f32())
    let count = try bounded(Int(try u32()), by: 13)
    var clusters: [RailCluster] = []
    clusters.reserveCapacity(count)
    for _ in 0..<count {
      clusters.append(
        RailCluster(
          lane: try u8(), tone: try u8(), style: try u8(), hue: Int(try u16()), y: CGFloat(try f32()),
          height: CGFloat(try f32())))
    }
    return RailSnapshot(height: height, clusters: clusters)
  }

  mutating func railHit() throws -> RailHit {
    let token = try u64()
    let row = Int(try i32())
    guard row != -2 else { return RailHit(token: token, row: row, title: "", lines: []) }
    let title = try str16()
    let count = try bounded(Int(try u16()), by: 6)
    var lines: [RailPeekLine] = []
    lines.reserveCapacity(count)
    for _ in 0..<count {
      lines.append(RailPeekLine(tone: try u8(), excerpt: try u8() != 0, glyph: try str16(), text: try str16()))
    }
    return RailHit(token: token, row: row, title: title, lines: lines)
  }

  mutating func layout() throws -> LayoutSnapshot {
    let count = try bounded(Int(try u32()), by: 7)
    var rows: [LayoutRow] = []
    rows.reserveCapacity(count)
    for _ in 0..<count {
      let key = try str16()
      let height = try f32()
      let flags = try u8()
      rows.append(
        LayoutRow(key: key, height: height, gapAbove: flags & 1 != 0, prompt: flags & 2 != 0, recap: flags & 4 != 0))
    }
    let reveal = try i32()
    let nonce = try u64()
    return LayoutSnapshot(rows: rows, revealRow: reveal >= 0 ? Int(reveal) : nil, revealNonce: nonce)
  }

  mutating func lines() throws -> TranscriptLines {
    let start = Int(try u32())
    let count = try bounded(Int(try u32()), by: 4)
    var rows: [[TranscriptLine]] = []
    rows.reserveCapacity(count)
    for _ in 0..<count {
      let lineCount = try bounded(Int(try u32()), by: 24)
      var row: [TranscriptLine] = []
      row.reserveCapacity(lineCount)
      for _ in 0..<lineCount { row.append(try line()) }
      rows.append(row)
    }
    return TranscriptLines(startRow: start, rows: rows)
  }

  private mutating func line() throws -> TranscriptLine {
    let tone = try u8()
    let gutterTone = try u8()
    let band = try u8()
    let flags = try u8()
    let indent = Int(try u16())
    let columns = Int(try u16())
    let gutter = try str16()
    let raw = try take(Int(try u32()))
    let text = String(decoding: raw, as: UTF8.self)
    var units = Utf16Offsets(raw)
    let runCount = try bounded(Int(try u16()), by: 9)
    var runs: [TextRun] = []
    runs.reserveCapacity(runCount)
    for _ in 0..<runCount {
      let byteStart = Int(try u32())
      let byteLen = Int(try u32())
      runs.append(TextRun(start: units.at(byteStart), end: units.at(byteStart + byteLen), intent: try u8()))
    }
    let elapsed = flags & 128 != 0 ? try f64() : nil
    var image: LineImage?
    if flags & 64 != 0 {
      image = LineImage(
        toolUseId: try str16(), sourceSeq: try i64(), partIndex: try i64(), mediaType: try str16(),
        bytes: try i64(), lines: Int(try u16()), name: try str16(), placeholder: try str16(),
        hostPath: try str16())
    }
    let role = LineRole(rawValue: try u8()) ?? .body
    let mark = try u8()
    let hue = Int(try u16())
    let face = try str16()
    let inkCount = try bounded(Int(try u16()), by: 11)
    var inks: [InkRun] = []
    inks.reserveCapacity(inkCount)
    for _ in 0..<inkCount {
      let byteStart = Int(try u32())
      let byteLen = Int(try u32())
      let kind = try u8()
      let value = try u16()
      let ink: LineInk
      switch kind {
      case 1: ink = .tone(UInt8(truncatingIfNeeded: value))
      case 2: ink = .hue(Int(value))
      case 3: ink = .face(hue: Int(value), key: try str16())
      default: throw SnapshotError(message: "ink kind \(kind)")
      }
      inks.append(InkRun(start: units.at(byteStart), end: units.at(byteStart + byteLen), ink: ink))
    }
    return TranscriptLine(
      tone: tone, gutterTone: gutterTone, band: band, flags: flags, indent: indent, columns: columns,
      gutter: gutter, text: text, runs: runs, elapsedSince: elapsed, image: image,
      role: role, mark: mark, hue: hue == 0xFFFF ? nil : hue, face: face, inks: inks)
  }
}

private struct Utf16Offsets {
  private let utf8: ArraySlice<UInt8>
  private var byte: Int
  private var unit = 0

  init(_ utf8: ArraySlice<UInt8>) {
    self.utf8 = utf8
    byte = utf8.startIndex
  }

  mutating func at(_ target: Int) -> Int {
    let goal = utf8.startIndex + min(target, utf8.count)
    if goal < byte {
      byte = utf8.startIndex
      unit = 0
    }
    while byte < goal {
      let lead = utf8[byte]
      let width = lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4
      byte += width
      unit += width == 4 ? 2 : 1
    }
    return unit
  }
}
