// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "WorkerDeckKit",
  platforms: [.iOS(.v18), .macOS(.v14)],
  products: [
    .library(name: "WorkerDeckKit", targets: ["WorkerDeckKit"]),
    // The Rust core, built into Native/ (gitignored) by `scripts/build-core.sh`.
    .library(name: "WorkerDeckSession", targets: ["WorkerDeckSession"]),
  ],
  targets: [
    .target(name: "WorkerDeckKit", dependencies: ["WorkerDeckCore"]),
    .testTarget(name: "WorkerDeckKitTests", dependencies: ["WorkerDeckKit", "WorkerDeckCore"]),
    .binaryTarget(name: "WorkerDeckCoreFFI", path: "Native/WdFFI.xcframework"),
    .target(
      name: "WorkerDeckCore", dependencies: ["WorkerDeckCoreFFI"], path: "Native/Bindings",
      swiftSettings: [.swiftLanguageMode(.v5)]),
    .target(name: "WorkerDeckSession", dependencies: ["WorkerDeckCore"]),
    .testTarget(name: "WorkerDeckCoreTests", dependencies: ["WorkerDeckCore"]),
    .testTarget(name: "WorkerDeckSessionTests", dependencies: ["WorkerDeckSession"]),
  ]
)
