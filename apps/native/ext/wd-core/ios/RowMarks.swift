import UIKit

// The drawn row marks of `packages/ui/src/components/terminal/row-mark.tsx`: 12 unit art, stroked 1.5 with round caps
// unless a shape says otherwise. The core names a line's mark; the classic glyph stays in its gutter for a host without them.
enum TermMark: String, Equatable, Sendable {
  case none
  case prompt, brief, thinking
  case thinkingLive = "thinking-live"
  case text
  case toolWaiting = "tool-waiting"
  case toolRunning = "tool-running"
  case toolDone = "tool-done"
  case toolFailed = "tool-failed"
  case result, shell
  case peerIn = "peer-in"
  case peerOut = "peer-out"
  case notice, fold
  case foldPending = "fold-pending"
  case file
  case todoPending = "todo-pending"
  case todoInProgress = "todo-in_progress"
  case todoCompleted = "todo-completed"

  var moves: Bool { self == .thinkingLive || self == .toolRunning || self == .foldPending }

  // A todo's mark stands over the first cell of the text, where the classic box glyph is.
  var overText: Bool { self == .todoPending || self == .todoInProgress || self == .todoCompleted }
}

enum RowMarkArt {
  private static let unit: CGFloat = 12
  private static let diamondPerimeter: CGFloat = 4 * (2 * 4.4 * 4.4).squareRoot()

  private static func lines(_ points: [[CGPoint]]) -> CGPath {
    let path = CGMutablePath()
    for run in points { path.addLines(between: run) }
    return path
  }

  private static func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }

  private static let chevron = lines([[p(4.25, 2.5), p(7.75, 6), p(4.25, 9.5)]])
  private static let rays = lines([[p(6, 1.5), p(6, 10.5)], [p(2.1, 3.75), p(9.9, 8.25)], [p(9.9, 3.75), p(2.1, 8.25)]])
  private static let diamond: CGPath = {
    let path = CGMutablePath()
    path.addLines(between: [p(6, 1.6), p(10.4, 6), p(6, 10.4), p(1.6, 6)])
    path.closeSubpath()
    return path
  }()
  private static let cross = lines([[p(3, 3), p(9, 9)], [p(9, 3), p(3, 9)]])
  private static let elbow: CGPath = {
    let path = CGMutablePath()
    path.move(to: p(2.75, 1))
    path.addArc(tangent1End: p(2.75, 7.25), tangent2End: p(10.5, 7.25), radius: 2)
    path.addLine(to: p(10.5, 7.25))
    return path
  }()
  private static let shellPrompt = lines([[p(2, 3.25), p(5, 6), p(2, 8.75)], [p(6.5, 9.25), p(10.25, 9.25)]])
  private static let peerIn = lines([[p(1.75, 2.5), p(1.75, 9.5)], [p(4.5, 6), p(10.5, 6)], [p(8, 3.5), p(10.5, 6), p(8, 8.5)]])
  private static let peerOut = lines([[p(10.25, 2.5), p(10.25, 9.5)], [p(7.5, 6), p(1.5, 6)], [p(4, 3.5), p(1.5, 6), p(4, 8.5)]])
  private static let triangle: CGPath = {
    let path = CGMutablePath()
    path.addLines(between: [p(6, 2), p(10.5, 9.75), p(1.5, 9.75)])
    path.closeSubpath()
    return path
  }()
  private static let foldArt = lines([[p(3, 2.25), p(6, 4.75), p(9, 2.25)], [p(3, 9.75), p(6, 7.25), p(9, 9.75)]])
  private static let fileArt = lines([[p(6, 1.5), p(6, 7.5)], [p(3.5, 5.25), p(6, 7.75), p(8.5, 5.25)], [p(2.5, 10.25), p(9.5, 10.25)]])
  private static let todoRect = CGRect(x: 2.25, y: 2.25, width: 7.5, height: 7.5)
  private static let todoBox = CGPath(roundedRect: todoRect, cornerWidth: 1.5, cornerHeight: 1.5, transform: nil)
  private static let check = lines([[p(4.25, 6.1), p(5.5, 7.4), p(7.9, 4.7)]])

  // 0 to 1, a slow breath for a thought or a fold still in flight.
  private static func breath(_ time: TimeInterval) -> CGFloat {
    0.45 + 0.55 * (0.5 + 0.5 * CGFloat(sin(time * 2 * .pi / 1.6)))
  }

  static func draw(_ mark: TermMark, in box: CGRect, color: UIColor, context: CGContext, time: TimeInterval, still: Bool) {
    guard mark != .none else { return }
    context.saveGState()
    defer { context.restoreGState() }
    context.translateBy(x: box.minX, y: box.minY)
    context.scaleBy(x: box.width / unit, y: box.height / unit)
    context.setLineCap(.round)
    context.setLineJoin(.round)
    context.setStrokeColor(color.cgColor)
    context.setFillColor(color.cgColor)

    func stroke(_ path: CGPath, _ width: CGFloat = 1.5) {
      context.setLineWidth(width)
      context.addPath(path)
      context.strokePath()
    }
    func fill(_ path: CGPath) {
      context.addPath(path)
      context.fillPath()
    }

    switch mark {
    case .none: break
    case .prompt: stroke(chevron, 1.75)
    case .brief: stroke(chevron)
    case .thinking: stroke(rays, 1.25)
    case .thinkingLive:
      context.setAlpha(still ? 1 : breath(time))
      stroke(rays, 1.25)
    case .text: fill(CGPath(ellipseIn: CGRect(x: 2.75, y: 2.75, width: 6.5, height: 6.5), transform: nil))
    case .toolWaiting: stroke(diamond)
    case .toolRunning:
      context.setAlpha(0.3)
      stroke(diamond)
      context.setAlpha(1)
      let phase = still ? 0 : CGFloat(time.truncatingRemainder(dividingBy: 1.2) / 1.2) * diamondPerimeter
      context.setLineDash(phase: -phase, lengths: [0.3 * diamondPerimeter, 0.7 * diamondPerimeter])
      stroke(diamond)
    case .toolDone:
      fill(diamond)
      stroke(diamond, 1)
    case .toolFailed: stroke(cross, 1.75)
    case .result: stroke(elbow, 1.25)
    case .shell: stroke(shellPrompt)
    case .peerIn: stroke(peerIn)
    case .peerOut: stroke(peerOut)
    case .notice:
      fill(triangle)
      stroke(triangle)
    case .fold: stroke(foldArt, 1.25)
    case .foldPending:
      context.setAlpha(still ? 1 : breath(time))
      stroke(foldArt, 1.25)
    case .file: stroke(fileArt)
    case .todoPending: stroke(todoBox, 1.25)
    case .todoInProgress:
      context.saveGState()
      context.addPath(todoBox)
      context.clip()
      context.fill(CGRect(x: todoRect.minX, y: todoRect.minY, width: 6 - todoRect.minX, height: todoRect.height))
      context.restoreGState()
      stroke(todoBox, 1.25)
    case .todoCompleted:
      stroke(todoBox, 1.25)
      stroke(check, 1.25)
    }
  }
}
