import UIKit

// A label drawn by Swift, proving a Swift view links into the nsh iOS host. Rust takes ownership of the returned view.
@_cdecl("wd_probe_view_new")
public func wdProbeViewNew() -> UnsafeMutableRawPointer {
  let label = UILabel()
  label.text = "Swift"
  label.textAlignment = .center
  label.font = .monospacedSystemFont(ofSize: 15, weight: .medium)
  label.textColor = .systemOrange
  return Unmanaged.passRetained(label as UIView).toOpaque()
}

@_cdecl("wd_probe_view_set_text")
public func wdProbeViewSetText(_ view: UnsafeMutableRawPointer, _ text: UnsafePointer<CChar>) {
  let label = Unmanaged<UIView>.fromOpaque(view).takeUnretainedValue() as? UILabel
  label?.text = String(cString: text)
}
