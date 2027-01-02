// Which of Apple's two push services issued this build's device token
// (ADR 0023). The server has to be told, because a token only works on the
// service that issued it.
//
// A build run from Xcode carries the profile it was signed with, and that
// profile says `development`. A TestFlight or App Store build carries no
// profile at all, and its tokens are always production ones.
import DielysCore
import Foundation

public enum PushEnvironment {
    /// - Parameter provisioningProfile: the contents of the app bundle's
    ///   `embedded.mobileprovision`, or nil when there is none.
    public static func detect(provisioningProfile: Data?) -> ApnsEnvironment {
        guard let provisioningProfile else { return .production }
        // A signed envelope around a property list. The list itself is plain
        // text inside it, so it can be read without unwrapping the signature.
        let text = String(decoding: provisioningProfile, as: UTF8.self)
        guard let key = text.range(of: "<key>aps-environment</key>") else { return .production }
        let after = text[key.upperBound...]
        guard let open = after.range(of: "<string>"),
            let close = after.range(of: "</string>"), open.upperBound <= close.lowerBound
        else { return .production }
        return after[open.upperBound..<close.lowerBound] == "development" ? .sandbox : .production
    }

    /// For the running app.
    public static func current(bundle: Bundle = .main) -> ApnsEnvironment {
        #if targetEnvironment(simulator)
            // It has no profile, like an App Store build, and only ever gets a
            // token from the sandbox.
            return .sandbox
        #else
            let profile = bundle.url(forResource: "embedded", withExtension: "mobileprovision")
                .flatMap { try? Data(contentsOf: $0) }
            return detect(provisioningProfile: profile)
        #endif
    }
}
