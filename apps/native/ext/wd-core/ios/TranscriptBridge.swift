import UIKit

// Holds the view weakly so Rust's worker can outlive it; decodes on the caller's thread, applies on main in call order.
// A detach is queued behind the old worker, so a sink can still speak after its view was bound again: it applies
// only while the view's bind epoch is the one it was made under.
final class TranscriptSink: @unchecked Sendable {
  private weak var view: TranscriptHostView?
  private let epoch: UInt64

  init(view: TranscriptHostView?, epoch: UInt64) {
    self.view = view
    self.epoch = epoch
  }

  private func apply(_ change: @escaping @Sendable @MainActor (TranscriptHostView) -> Void) {
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated {
        guard let self, let view = self.view, view.sinkEpoch == self.epoch else { return }
        change(view)
      }
    }
  }

  func layout(_ data: Data) {
    guard let snapshot = try? Snapshots.transcriptLayout(data) else { return }
    apply { $0.lay(snapshot) }
  }

  func lines(_ data: Data) {
    guard let snapshot = try? Snapshots.transcriptLines(data) else { return }
    apply { $0.show(snapshot) }
  }

  func pinned(_ data: Data) {
    guard let snapshot = try? Snapshots.transcriptLines(data) else { return }
    apply { $0.pinned(snapshot) }
  }

  func railSized(_ height: Double, _ viewport: Double) {
    apply { $0.railSized(CGFloat(height), CGFloat(viewport)) }
  }

  func rail(_ data: Data) {
    guard let snapshot = try? Snapshots.rail(data) else { return }
    apply { $0.rail(snapshot) }
  }

  func railHit(_ data: Data) {
    guard let hit = try? Snapshots.railHit(data) else { return }
    apply { $0.railHit(hit) }
  }

  func faces() {
    apply { $0.facesChanged() }
  }

  func menu(_ data: Data) {
    guard let spec = try? JSONDecoder().decode(RowMenuSpec.self, from: data) else { return }
    apply { $0.menu(spec) }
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
  let epoch = MainActor.assumeIsolated { host?.sinkEpoch ?? 0 }
  return Unmanaged.passRetained(TranscriptSink(view: host, epoch: epoch)).toOpaque()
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

@_cdecl("wd_transcript_sink_rail_sized")
public func wdTranscriptSinkRailSized(_ sink: UnsafeMutableRawPointer, _ height: Double, _ viewport: Double) {
  Unmanaged<TranscriptSink>.fromOpaque(sink).takeUnretainedValue().railSized(height, viewport)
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

@_cdecl("wd_transcript_sink_menu")
public func wdTranscriptSinkMenu(_ sink: UnsafeMutableRawPointer, _ bytes: UnsafePointer<UInt8>?, _ len: Int) {
  Unmanaged<TranscriptSink>.fromOpaque(sink).takeUnretainedValue().menu(copied(bytes, len))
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
