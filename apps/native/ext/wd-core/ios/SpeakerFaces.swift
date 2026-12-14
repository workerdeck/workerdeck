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

// A speaker's tile: an initial on the identity's wash, as wide as an agent's robot (26 of 32, 3 from the bottom).
enum SpeakerFace {
  static let size: CGFloat = 20
  static let mini: CGFloat = 14

  static func initial(of name: String) -> String {
    name.trimmingCharacters(in: .whitespaces).first.map { String($0).uppercased() } ?? "?"
  }

  static func drawTile(initial: String, hue: Int, in box: CGRect, context: CGContext) {
    let side = box.width * 0.8125
    let tile = CGRect(x: box.midX - side / 2, y: box.maxY - box.height * 0.09375 - side, width: side, height: side)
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
