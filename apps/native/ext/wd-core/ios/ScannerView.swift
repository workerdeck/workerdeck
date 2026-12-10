import AVFoundation
import UIKit

@_silgen_name("wd_scanner_found")
func wdScannerFound(_ id: UInt64, _ text: UnsafePointer<CChar>)

@_silgen_name("wd_scanner_failed")
func wdScannerFailed(_ id: UInt64, _ reason: UnsafePointer<CChar>)

final class ScannerView: UIView, AVCaptureMetadataOutputObjectsDelegate {
  private let id: UInt64
  private let session = AVCaptureSession()
  private let queue = DispatchQueue(label: "wd.scanner")
  private var preview: AVCaptureVideoPreviewLayer?
  private var configured = false
  private var last: String?

  init(id: UInt64) {
    self.id = id
    super.init(frame: .zero)
    backgroundColor = .black
    clipsToBounds = true
  }

  required init?(coder: NSCoder) { nil }

  override func layoutSubviews() {
    super.layoutSubviews()
    preview?.frame = bounds
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      queue.async { [session] in session.stopRunning() }
      return
    }
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: start()
    case .notDetermined:
      AVCaptureDevice.requestAccess(for: .video) { granted in
        DispatchQueue.main.async { granted ? self.start() : self.fail("denied") }
      }
    default: fail("denied")
    }
  }

  private func fail(_ reason: String) {
    reason.withCString { wdScannerFailed(id, $0) }
  }

  private func start() {
    guard window != nil else { return }
    if !configured {
      guard configure() else { return fail("unavailable") }
      configured = true
    }
    queue.async { [session] in
      if !session.isRunning { session.startRunning() }
    }
  }

  private func configure() -> Bool {
    guard let camera = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
      let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input)
    else { return false }
    let output = AVCaptureMetadataOutput()
    session.beginConfiguration()
    session.addInput(input)
    guard session.canAddOutput(output) else {
      session.commitConfiguration()
      return false
    }
    session.addOutput(output)
    output.setMetadataObjectsDelegate(self, queue: .main)
    output.metadataObjectTypes = output.availableMetadataObjectTypes.contains(.qr) ? [.qr] : []
    session.commitConfiguration()
    let layer = AVCaptureVideoPreviewLayer(session: session)
    layer.videoGravity = .resizeAspectFill
    layer.frame = bounds
    self.layer.insertSublayer(layer, at: 0)
    preview = layer
    return true
  }

  func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
    guard let code = objects.compactMap({ $0 as? AVMetadataMachineReadableCodeObject }).first?.stringValue, code != last else { return }
    last = code
    code.withCString { wdScannerFound(id, $0) }
  }
}

@_cdecl("wd_scanner_view_new")
public func wdScannerViewNew(_ id: UInt64) -> UnsafeMutableRawPointer {
  Unmanaged.passRetained(ScannerView(id: id) as UIView).toOpaque()
}
