// swift-tools-version: 6.0
// The iPhone app's logic, apart from its screens (ADR 0022): wire format,
// ordering, replica, outbox and sync. No SwiftUI, no UIKit and no dependency
// but Foundation (N1), so it builds and tests on Linux as well as on a Mac.
import PackageDescription

let package = Package(
    name: "DielysCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "DielysCore", targets: ["DielysCore"])
    ],
    targets: [
        .target(name: "DielysCore"),
        .testTarget(name: "DielysCoreTests", dependencies: ["DielysCore"]),
    ]
)
