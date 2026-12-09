import UIKit

@_silgen_name("wd_transcript_image")
func wdTranscriptImage(
  _ handle: UInt64, _ request: UInt64, _ toolUseId: UnsafePointer<CChar>, _ seq: Int64, _ part: Int64,
  _ hostPath: UnsafePointer<CChar>)

enum TerminalImageState {
  case placeholder
  case loaded(UIImage)
  case failed
}

// The pictures a transcript's boxes show, fetched by Rust once per box as rows come on screen: decoded images in an
// `NSCache` the system may evict, a failed set so a stale address settles on "image unavailable" instead of retrying.
@MainActor
final class TranscriptImages {
  static let shared = TranscriptImages()

  private let cache = NSCache<NSString, UIImage>()
  private var failed: Set<String> = []
  private var waiting: [String: [(TerminalImageState) -> Void]] = [:]
  private var requests: [UInt64: String] = [:]
  private var next: UInt64 = 1

  func state(for box: TermImageBox) -> TerminalImageState {
    if let image = cache.object(forKey: box.key as NSString) { return .loaded(image) }
    return failed.contains(box.key) ? .failed : .placeholder
  }

  func load(_ box: TermImageBox, handle: UInt64, onSettle: @escaping (TerminalImageState) -> Void) {
    guard handle != 0, case .placeholder = state(for: box) else { return }
    let key = box.key
    if waiting[key] != nil {
      waiting[key]?.append(onSettle)
      return
    }
    waiting[key] = [onSettle]
    let request = next
    next += 1
    requests[request] = key
    box.toolUseId.withCString { toolUseId in
      (box.hostPath ?? "").withCString { hostPath in
        wdTranscriptImage(handle, request, toolUseId, Int64(box.sourceSeq), Int64(box.partIndex), hostPath)
      }
    }
  }

  func settle(_ request: UInt64, _ data: Data?) {
    guard let key = requests.removeValue(forKey: request) else { return }
    let state: TerminalImageState
    if let data, let image = UIImage(data: data) {
      cache.setObject(image, forKey: key as NSString)
      state = .loaded(image)
    } else {
      failed.insert(key)
      state = .failed
    }
    waiting.removeValue(forKey: key)?.forEach { $0(state) }
  }
}

@_cdecl("wd_transcript_image_done")
public func wdTranscriptImageDone(_ request: UInt64, _ bytes: UnsafePointer<UInt8>?, _ len: Int, _ ok: Bool) {
  let data = ok ? bytes.map { Data(bytes: $0, count: len) } ?? Data() : nil
  DispatchQueue.main.async {
    MainActor.assumeIsolated { TranscriptImages.shared.settle(request, data) }
  }
}
