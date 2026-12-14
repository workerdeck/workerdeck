import UIKit

// Holds the view weakly so Rust's worker can outlive it; decodes on the caller's thread, applies on main in call order.
final class TranscriptSink: @unchecked Sendable {
  private weak var view: TranscriptHostView?

  init(view: TranscriptHostView?) {
    self.view = view
  }

  func layout(_ data: Data) {
    guard let snapshot = try? Snapshots.transcriptLayout(data) else { return }
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated { self?.view?.lay(snapshot) }
    }
  }

  func lines(_ data: Data) {
    guard let snapshot = try? Snapshots.transcriptLines(data) else { return }
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated { self?.view?.show(snapshot) }
    }
  }

  func pinned(_ data: Data) {
    guard let snapshot = try? Snapshots.transcriptLines(data) else { return }
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated { self?.view?.pinned(snapshot) }
    }
  }

  func rail(_ data: Data) {
    guard let snapshot = try? Snapshots.rail(data) else { return }
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated { self?.view?.rail(snapshot) }
    }
  }

  func railHit(_ data: Data) {
    guard let hit = try? Snapshots.railHit(data) else { return }
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated { self?.view?.railHit(hit) }
    }
  }

  func faces() {
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated { self?.view?.facesChanged() }
    }
  }
}

private func copied(_ bytes: UnsafePointer<UInt8>?, _ len: Int) -> Data {
  guard let bytes, len > 0 else { return Data() }
  return Data(bytes: bytes, count: len)
}

private func names(_ text: UnsafePointer<CChar>) -> [String] {
  String(cString: text).split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
}

@_cdecl("wd_transcript_view_new")
public func wdTranscriptViewNew() -> UnsafeMutableRawPointer {
  let view = MainActor.assumeIsolated { Unmanaged.passRetained(TranscriptHostView() as UIView) }
  return view.toOpaque()
}

@_cdecl("wd_transcript_view_set_session")
public func wdTranscriptViewSetSession(_ view: UnsafeMutableRawPointer, _ handle: UInt64) {
  MainActor.assumeIsolated {
    (Unmanaged<UIView>.fromOpaque(view).takeUnretainedValue() as? TranscriptHostView)?.setSession(handle)
  }
}

@_cdecl("wd_transcript_view_set_binding")
public func wdTranscriptViewSetBinding(_ view: UnsafeMutableRawPointer, _ id: UInt64) {
  MainActor.assumeIsolated {
    (Unmanaged<UIView>.fromOpaque(view).takeUnretainedValue() as? TranscriptHostView)?.binding = id
  }
}

@_cdecl("wd_transcript_view_set_inset")
public func wdTranscriptViewSetInset(_ view: UnsafeMutableRawPointer, _ bottom: Double) {
  MainActor.assumeIsolated {
    (Unmanaged<UIView>.fromOpaque(view).takeUnretainedValue() as? TranscriptHostView)?.setDock(CGFloat(bottom))
  }
}

@_cdecl("wd_transcript_sink_new")
public func wdTranscriptSinkNew(_ view: UnsafeMutableRawPointer) -> UnsafeMutableRawPointer {
  let host = Unmanaged<UIView>.fromOpaque(view).takeUnretainedValue() as? TranscriptHostView
  return Unmanaged.passRetained(TranscriptSink(view: host)).toOpaque()
}

@_cdecl("wd_transcript_sink_layout")
public func wdTranscriptSinkLayout(_ sink: UnsafeMutableRawPointer, _ bytes: UnsafePointer<UInt8>?, _ len: Int) {
  Unmanaged<TranscriptSink>.fromOpaque(sink).takeUnretainedValue().layout(copied(bytes, len))
}

@_cdecl("wd_transcript_sink_lines")
public func wdTranscriptSinkLines(_ sink: UnsafeMutableRawPointer, _ bytes: UnsafePointer<UInt8>?, _ len: Int) {
  Unmanaged<TranscriptSink>.fromOpaque(sink).takeUnretainedValue().lines(copied(bytes, len))
}

@_cdecl("wd_transcript_sink_pinned")
public func wdTranscriptSinkPinned(_ sink: UnsafeMutableRawPointer, _ bytes: UnsafePointer<UInt8>?, _ len: Int) {
  Unmanaged<TranscriptSink>.fromOpaque(sink).takeUnretainedValue().pinned(copied(bytes, len))
}

@_cdecl("wd_transcript_sink_rail")
public func wdTranscriptSinkRail(_ sink: UnsafeMutableRawPointer, _ bytes: UnsafePointer<UInt8>?, _ len: Int) {
  Unmanaged<TranscriptSink>.fromOpaque(sink).takeUnretainedValue().rail(copied(bytes, len))
}

@_cdecl("wd_transcript_sink_rail_hit")
public func wdTranscriptSinkRailHit(_ sink: UnsafeMutableRawPointer, _ bytes: UnsafePointer<UInt8>?, _ len: Int) {
  Unmanaged<TranscriptSink>.fromOpaque(sink).takeUnretainedValue().railHit(copied(bytes, len))
}

@_cdecl("wd_transcript_sink_faces")
public func wdTranscriptSinkFaces(_ sink: UnsafeMutableRawPointer) {
  Unmanaged<TranscriptSink>.fromOpaque(sink).takeUnretainedValue().faces()
}

@_cdecl("wd_transcript_sink_release")
public func wdTranscriptSinkRelease(_ sink: UnsafeMutableRawPointer) {
  Unmanaged<TranscriptSink>.fromOpaque(sink).release()
}

@_cdecl("wd_transcript_names")
public func wdTranscriptNames(_ tones: UnsafePointer<CChar>, _ bands: UnsafePointer<CChar>, _ marks: UnsafePointer<CChar>) {
  CoreNames.tones = names(tones).map { TermTone(rawValue: $0) ?? .fg }
  CoreNames.bands = names(bands).map { TermBand(rawValue: $0) ?? .none }
  CoreNames.marks = names(marks).map { TermMark(rawValue: $0) ?? .none }
}
