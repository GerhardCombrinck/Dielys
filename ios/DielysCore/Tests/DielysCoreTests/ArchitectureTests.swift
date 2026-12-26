// ADR 0022: the logic is a package apart from the screens, with no SwiftUI, no
// UIKit and no dependency but Foundation (N1). That is what lets it be tested
// without a phone, a simulator or a Mac. This fails when a source file imports
// anything else.
import Foundation
import Testing

@Suite("The logic package stays free of screens and dependencies (ADR 0022)")
struct ArchitectureTests {
    private static let allowedImports: Set<String> = ["Foundation"]

    private static let sources = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // DielysCoreTests
        .deletingLastPathComponent()  // Tests
        .deletingLastPathComponent()  // DielysCore
        .appendingPathComponent("Sources")

    private func swiftFiles() -> [URL] {
        let files = FileManager.default.enumerator(at: Self.sources, includingPropertiesForKeys: nil)
        return (files?.allObjects as? [URL] ?? []).filter { $0.pathExtension == "swift" }
    }

    @Test("finds the source files")
    func findsSources() {
        #expect(swiftFiles().count >= 9)
    }

    @Test("no source file imports anything but Foundation")
    func imports() throws {
        for file in swiftFiles() {
            let text = try String(contentsOf: file, encoding: .utf8)
            for line in text.split(separator: "\n") {
                let words = line.split(separator: " ")
                // `import X`, `@testable import X`, `public import X`, `import struct X.Y`.
                guard let at = words.firstIndex(of: "import"), at <= 1, at + 1 < words.count else {
                    continue
                }
                if line.hasPrefix("//") || line.hasPrefix(" ") { continue }
                let kinds: Set<Substring> = ["struct", "class", "enum", "protocol", "func", "var", "let", "typealias"]
                let named = kinds.contains(words[at + 1]) && at + 2 < words.count ? words[at + 2] : words[at + 1]
                let module = String(named.split(separator: ".")[0])
                #expect(
                    Self.allowedImports.contains(module),
                    "\(file.lastPathComponent) imports \(module)"
                )
            }
        }
    }
}
