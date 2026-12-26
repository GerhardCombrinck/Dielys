// swift-tools-version: 6.0
// The iPhone app without its screens (ADR 0022).
//
// `DielysCore` is the logic: wire format, ordering, replica, outbox, sync, the
// API client and the sockets. No SwiftUI, no UIKit and no dependency but
// Foundation (N1), so it builds and tests on Linux as well as on a Mac.
//
// `DielysDesign` is the colours and the words, written by `design/generate.mjs`
// and never edited by hand.
//
// `DielysStore` keeps the replica in SQLite. It is apart from the logic
// because it is the one place that needs something besides Foundation: the
// system's own SQLite, which is not a package and is not downloaded.
//
// `DielysRuntime` is one signed-in account put together: the store, the sync,
// the sockets and the notifications, told only when the app comes and goes.
// Still no Apple framework, so the whole of it runs in a test.
//
// `DielysPlatform` is the few things only the system can do: HTTP, a
// WebSocket, the keychain and the notification centre, each behind an
// interface the logic already defines. The first two also compile on Linux;
// the other two are Apple-only and compile to nothing there.
import PackageDescription

let package = Package(
    name: "DielysCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "DielysCore", targets: ["DielysCore"]),
        .library(name: "DielysDesign", targets: ["DielysDesign"]),
        .library(name: "DielysStore", targets: ["DielysStore"]),
        .library(name: "DielysRuntime", targets: ["DielysRuntime"]),
        .library(name: "DielysPlatform", targets: ["DielysPlatform"]),
    ],
    targets: [
        .target(name: "DielysCore"),
        .target(name: "DielysDesign"),
        .systemLibrary(name: "CSQLite", providers: [.apt(["libsqlite3-dev"])]),
        .target(name: "DielysStore", dependencies: ["DielysCore", "CSQLite"]),
        .target(name: "DielysRuntime", dependencies: ["DielysCore", "DielysDesign", "DielysStore"]),
        .target(name: "DielysPlatform", dependencies: ["DielysCore", "DielysRuntime"]),
        .testTarget(
            name: "DielysCoreTests",
            dependencies: ["DielysCore", "DielysDesign", "DielysStore", "DielysRuntime", "DielysPlatform"]
        ),
    ]
)
