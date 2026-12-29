import UIKit

@_silgen_name("wd_identity_color")
private func wdIdentityColor(_ hue: UInt16, _ dark: Bool, _ role: UInt8) -> UInt32

// A hue is a colour only together with the theme: the core answers ARGB for a name, a prompt band and a face's wash.
enum IdentityColor {
  enum Role: UInt8 {
    case name, band, faceWash
  }

  static func ui(_ hue: Int, _ role: Role) -> UIColor {
    UIColor { traits in
      let argb = wdIdentityColor(UInt16(clamping: hue), traits.userInterfaceStyle == .dark, role.rawValue)
      return UIColor(
        red: CGFloat((argb >> 16) & 0xff) / 255, green: CGFloat((argb >> 8) & 0xff) / 255,
        blue: CGFloat(argb & 0xff) / 255, alpha: CGFloat((argb >> 24) & 0xff) / 255)
    }
  }
}

// A speaker's tile: an initial on the identity's wash, as wide as an agent's animal (26 of 32, 3 from the bottom).
enum SpeakerFace {
  static let size: CGFloat = 20
  static let mini: CGFloat = 14

  static func initial(of name: String) -> String {
    name.trimmingCharacters(in: .whitespaces).first.map { String($0).uppercased() } ?? "?"
  }

  private static func tileRect(in box: CGRect) -> CGRect {
    let side = box.width * 0.8125
    return CGRect(x: box.midX - side / 2, y: box.maxY - box.height * 0.09375 - side, width: side, height: side)
  }

  // A person's face key (`person:<authorKey>`, or a reaction's `person-key:<presence key>`): their picture on the tile once the core has it, else the initial.
  static func drawPerson(handle: UInt64, key: String, initial: String, hue: Int, in box: CGRect, context: CGContext) {
    guard let picture = PersonPicture.image(handle: handle, key: key) else {
      drawTile(initial: initial, hue: hue, in: box, context: context)
      return
    }
    let tile = tileRect(in: box)
    let shape = UIBezierPath(roundedRect: tile.insetBy(dx: 0.5, dy: 0.5), cornerRadius: tile.width * 0.23)
    context.saveGState()
    shape.addClip()
    let scale = max(tile.width / picture.size.width, tile.height / picture.size.height)
    let drawn = CGSize(width: picture.size.width * scale, height: picture.size.height * scale)
    picture.draw(in: CGRect(x: tile.midX - drawn.width / 2, y: tile.midY - drawn.height / 2, width: drawn.width, height: drawn.height))
    context.restoreGState()
    context.saveGState()
    IdentityColor.ui(hue, .name).withAlphaComponent(0.6).setStroke()
    shape.lineWidth = 1
    shape.stroke()
    context.restoreGState()
  }

  static func drawTile(initial: String, hue: Int, in box: CGRect, context: CGContext) {
    let tile = tileRect(in: box)
    let side = tile.width
    let name = IdentityColor.ui(hue, .name)
    let shape = UIBezierPath(roundedRect: tile.insetBy(dx: 0.5, dy: 0.5), cornerRadius: side * 0.23)
    context.saveGState()
    IdentityColor.ui(hue, .faceWash).setFill()
    shape.fill()
    name.withAlphaComponent(0.6).setStroke()
    shape.lineWidth = 1
    shape.stroke()
    let font = UIFont.systemFont(ofSize: box.width <= mini ? 8 : 9, weight: .semibold)
    let text = initial as NSString
    let measured = text.size(withAttributes: [.font: font])
    text.draw(
      at: CGPoint(x: tile.midX - measured.width / 2, y: tile.midY - measured.height / 2),
      withAttributes: [.font: font, .foregroundColor: name])
    context.restoreGState()
  }
}

@_silgen_name("wd_speaker_face")
private func wdSpeakerFace(_ handle: UInt64, _ key: UnsafePointer<CChar>?, _ size: Double, _ dark: Bool) -> UnsafeMutablePointer<CChar>?
@_silgen_name("wd_speaker_face_free")
private func wdSpeakerFaceFree(_ ops: UnsafeMutablePointer<CChar>?)
@_silgen_name("wd_speaker_face_generation")
private func wdSpeakerFaceGeneration(_ handle: UInt64) -> UInt64
@_silgen_name("wd_speaker_picture")
private func wdSpeakerPicture(_ handle: UInt64, _ key: UnsafePointer<CChar>?, _ len: UnsafeMutablePointer<Int>) -> UnsafeMutablePointer<UInt8>?
@_silgen_name("wd_speaker_picture_free")
private func wdSpeakerPictureFree(_ bytes: UnsafeMutablePointer<UInt8>?, _ len: Int)

// A person's picture for a face key, decoded once per handle, key and cast generation (a landed picture moves it).
// None is never kept: each draw without one asks the core again, which is what starts a load after a backoff.
enum PersonPicture {
  private static var cache: [String: UIImage] = [:]

  static func image(handle: UInt64, key: String) -> UIImage? {
    guard handle != 0, key.hasPrefix("person:") || key.hasPrefix("person-key:") else { return nil }
    let id = "\(handle)|\(wdSpeakerFaceGeneration(handle))|\(key)"
    if let held = cache[id] { return held }
    var len = 0
    let raw = key.withCString { wdSpeakerPicture(handle, $0, &len) }
    let image = raw.flatMap { UIImage(data: Data(bytes: $0, count: len)) }
    wdSpeakerPictureFree(raw, len)
    if let image {
      if cache.count > 64 { cache.removeAll() }
      cache[id] = image
    }
    return image
  }
}

// An agent's animal for a face key, from the core's drawing ops (`cast::face_ops`), still. Parsed once per handle, key,
// size, appearance and cast generation; nil (a person, an unknown peer) leaves the initial tile to the caller.
enum FoldFace {
  private struct Paint {
    var fill: CGColor?
    var stroke: CGColor?
    var width: CGFloat
    var roundCap: Bool
    var roundJoin: Bool
    var opacity: CGFloat
  }

  private enum Op {
    case push(CGAffineTransform, CGPath?)
    case pop
    case shape(CGPath, Paint)
  }

  private struct Drawing {
    var opacity: CGFloat
    var ops: [Op]
  }

  private static var cache: [String: Drawing?] = [:]

  static func draw(handle: UInt64, key: String, in box: CGRect, context: CGContext) -> Bool {
    guard handle != 0, !key.isEmpty else { return false }
    let dark = UITraitCollection.current.userInterfaceStyle == .dark
    let id = "\(handle)|\(wdSpeakerFaceGeneration(handle))|\(key)|\(box.width)|\(dark)"
    let drawing: Drawing?
    if let held = cache[id] {
      drawing = held
    } else {
      if cache.count > 256 { cache.removeAll() }
      let raw = key.withCString { wdSpeakerFace(handle, $0, Double(box.width), dark) }
      drawing = raw.flatMap { parse(String(cString: $0)) }
      wdSpeakerFaceFree(raw)
      cache[id] = drawing
    }
    guard let drawing else { return false }
    context.saveGState()
    context.translateBy(x: box.minX, y: box.minY)
    context.scaleBy(x: box.width / 32, y: box.height / 32)
    if drawing.opacity < 1 {
      context.setAlpha(drawing.opacity)
      context.beginTransparencyLayer(auxiliaryInfo: nil)
    }
    for op in drawing.ops {
      switch op {
      case .push(let transform, let clip):
        context.saveGState()
        context.concatenate(transform)
        if let clip {
          context.addPath(clip)
          context.clip()
        }
      case .pop:
        context.restoreGState()
      case .shape(let path, let paint):
        context.setAlpha(paint.opacity)
        if let fill = paint.fill {
          context.addPath(path)
          context.setFillColor(fill)
          context.fillPath()
        }
        if let stroke = paint.stroke {
          context.addPath(path)
          context.setStrokeColor(stroke)
          context.setLineWidth(paint.width)
          context.setLineCap(paint.roundCap ? .round : .butt)
          context.setLineJoin(paint.roundJoin ? .round : .miter)
          context.strokePath()
        }
      }
    }
    if drawing.opacity < 1 { context.endTransparencyLayer() }
    context.restoreGState()
    return true
  }

  private static func color(_ token: Substring) -> CGColor? {
    guard token != "-", let argb = UInt32(token, radix: 16) else { return nil }
    let part = { (shift: UInt32) in CGFloat((argb >> shift) & 0xff) / 255 }
    return UIColor(displayP3Red: part(16), green: part(8), blue: part(0), alpha: part(24)).cgColor
  }

  private static func number(_ token: Substring?) -> CGFloat { CGFloat(Double(token ?? "") ?? 0) }

  private static func paint(_ t: ArraySlice<Substring>) -> Paint {
    let at = { (i: Int) in t.count > i ? t[t.startIndex + i] : "" }
    return Paint(
      fill: color(at(0)), stroke: color(at(1)), width: number(at(2)), roundCap: at(3) == "1", roundJoin: at(4) == "1",
      opacity: number(at(5)))
  }

  private static func rounded(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat) -> CGPath {
    let radius = max(0, min(r, w / 2, h / 2))
    return CGPath(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerWidth: radius, cornerHeight: radius, transform: nil)
  }

  private static func svg(_ d: Substring) -> CGPath {
    let path = CGMutablePath()
    var command: Character = "M"
    var numbers: [CGFloat] = []
    var token = ""
    func flushNumber() {
      if !token.isEmpty, let value = Double(token) { numbers.append(CGFloat(value)) }
      token = ""
    }
    func flushCommand() {
      switch command {
      case "M" where numbers.count >= 2: path.move(to: CGPoint(x: numbers[0], y: numbers[1]))
      case "L" where numbers.count >= 2: path.addLine(to: CGPoint(x: numbers[0], y: numbers[1]))
      case "Q" where numbers.count >= 4:
        path.addQuadCurve(to: CGPoint(x: numbers[2], y: numbers[3]), control: CGPoint(x: numbers[0], y: numbers[1]))
      case "Z": path.closeSubpath()
      default: break
      }
      numbers = []
    }
    for char in d {
      if "MLQZ".contains(char) {
        flushNumber()
        flushCommand()
        command = char
      } else if char == " " {
        flushNumber()
      } else {
        token.append(char)
      }
    }
    flushNumber()
    flushCommand()
    return path
  }

  private static func parse(_ text: String) -> Drawing? {
    var drawing = Drawing(opacity: 1, ops: [])
    for line in text.split(separator: "\n") {
      let t = line.split(separator: " ", omittingEmptySubsequences: true)
      guard let head = t.first else { continue }
      switch head {
      case "face":
        drawing.opacity = number(t.dropFirst().first)
      case "push":
        let n = (1...6).map { number(t.count > $0 ? t[$0] : nil) }
        var clip: CGMutablePath?
        var i = 7
        while i + 5 < t.count, t[i] == "clip" {
          clip = clip ?? CGMutablePath()
          clip?.addPath(rounded(number(t[i + 1]), number(t[i + 2]), number(t[i + 3]), number(t[i + 4]), number(t[i + 5])))
          i += 6
        }
        drawing.ops.append(.push(CGAffineTransform(a: n[0], b: n[1], c: n[2], d: n[3], tx: n[4], ty: n[5]), clip))
      case "pop":
        drawing.ops.append(.pop)
      case "rect" where t.count >= 12:
        let path = rounded(number(t[1]), number(t[2]), number(t[3]), number(t[4]), number(t[5]))
        drawing.ops.append(.shape(path, paint(t[6...])))
      case "path" where t.count >= 7:
        // The `d` is everything after the six paint tokens: it holds spaces of its own.
        let rest = line.split(separator: " ", maxSplits: 7, omittingEmptySubsequences: true)
        drawing.ops.append(.shape(svg(rest.count > 7 ? rest[7] : ""), paint(t[1...6])))
      default:
        continue
      }
    }
    return drawing.ops.isEmpty ? nil : drawing
  }
}
