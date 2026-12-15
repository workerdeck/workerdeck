import UIKit

// Ported value for value from `packages/ui/src/styles/terminal.css`.
enum TerminalPalette {
  static func uiColor(_ tone: TermTone) -> UIColor {
    switch tone {
    case .fg: return dynamic(dark: 0xd4_d4_d4, light: 0x2f_2f_2f)
    case .bright: return dynamic(dark: 0xff_ff_ff, light: 0x00_00_00)
    case .dim: return dynamic(dark: 0x8a_8a_8a, light: 0x6b_6b_6b)
    case .faint: return dynamic(dark: 0x6a_6a_6a, light: 0x8d_8d_8d)
    case .mark: return dynamic(dark: 0xd9_77_57, light: 0xbf_5b_3d)
    case .blue: return dynamic(dark: 0xaf_b9_fe, light: 0x0a_66_c2)
    case .green: return dynamic(dark: 0x4e_c9_a0, light: 0x16_79_4a)
    case .red: return dynamic(dark: 0xf1_4c_4c, light: 0xc6_28_28)
    case .yellow: return dynamic(dark: 0xd7_ba_7d, light: 0x8a_6d_00)
    case .magenta: return dynamic(dark: 0xc5_86_c0, light: 0x8b_3a_8b)
    case .peer: return dynamic(dark: 0x56_d4_dd, light: 0x0e_74_90)
    case .diffAdd: return dynamic(dark: 0xb5_e8_a9, light: 0x12_49_2a)
    case .diffRemove: return dynamic(dark: 0xf0_a6_a6, light: 0x7a_1f_24)
    case .diffContext: return dynamic(dark: 0x9a_9a_9a, light: 0x4a_4a_4a)
    case .diffNumber: return dynamic(dark: 0x5a_5a_5a, light: 0x9a_9a_9a)
    }
  }

  static func uiBand(_ band: TermBand) -> UIColor {
    switch band {
    case .none: return .clear
    case .output: return dynamicAlpha(dark: 0.04, light: 0.04)
    case .user: return dynamicAlpha(dark: 0.05, light: 0.05)
    case .diffAdd: return dynamic(dark: 0x16_30_1a, light: 0xe2_f6_e5)
    case .diffRemove: return dynamic(dark: 0x3a_15_18, light: 0xfb_e6_e7)
    }
  }

  static var uiOpenWash: UIColor {
    UIColor { traits in
      traits.userInterfaceStyle == .dark
        ? rgb(0xd7_ba_7d).withAlphaComponent(0.10)
        : rgb(0xd7_ba_7d).withAlphaComponent(0.25)
    }
  }

  static var uiPressable: UIColor { dynamicAlpha(dark: 0.028, light: 0.024) }

  static var uiNestedRule: UIColor {
    dynamic(dark: 0x6a_6a_6a, light: 0x8d_8d_8d).withAlphaComponent(0.5)
  }

  private static func dynamic(dark: UInt32, light: UInt32) -> UIColor {
    UIColor { traits in
      traits.userInterfaceStyle == .dark ? rgb(dark) : rgb(light)
    }
  }

  private static func dynamicAlpha(dark: CGFloat, light: CGFloat) -> UIColor {
    UIColor { traits in
      traits.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: dark) : UIColor(white: 0, alpha: light)
    }
  }

  private static func rgb(_ value: UInt32) -> UIColor {
    UIColor(
      red: CGFloat((value >> 16) & 0xff) / 255, green: CGFloat((value >> 8) & 0xff) / 255,
      blue: CGFloat(value & 0xff) / 255, alpha: 1)
  }
}

// N pre-wrapped lines render at exactly N × `line` points: the core wraps against these numbers and the cell draws at them.
struct TerminalTypography: Equatable {
  let uiFont: UIFont
  let fontSize: CGFloat
  let cell: CGFloat
  let line: CGFloat

  // Floored: a fractional width could round a column into existence that the frame cannot hold.
  func metrics(width: CGFloat) -> TerminalMetrics {
    TerminalMetrics(cell: cell, line: line, width: floor(width), fontSize: fontSize)
  }

  func uiFont(bold: Bool, italic: Bool) -> UIFont {
    var font = bold ? UIFont.monospacedSystemFont(ofSize: fontSize, weight: .semibold) : uiFont
    if italic, let descriptor = font.fontDescriptor.withSymbolicTraits(.traitItalic) {
      font = UIFont(descriptor: descriptor, size: fontSize)
    }
    return font
  }

  static let sessionFontSize: CGFloat = 12

  static let session = measure(fontSize: sessionFontSize)

  // The cell is the measured advance, unrounded, so `cols · advance <= body` holds exactly; only the line is whole.
  static func measure(fontSize raw: CGFloat) -> TerminalTypography {
    let size = max(8, raw.rounded())
    let uiFont = UIFont.monospacedSystemFont(ofSize: size, weight: .regular)
    let sample = String(repeating: "0", count: 200) as NSString
    let advance = sample.size(withAttributes: [.font: uiFont]).width / 200
    let cell = (advance * 1000).rounded() / 1000
    let line = max(ceil(uiFont.lineHeight), (size * 18 / 13).rounded())
    return TerminalTypography(uiFont: uiFont, fontSize: size, cell: cell, line: line)
  }
}
