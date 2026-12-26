// The wake push and the call that says where to send it. The Swift reading of
// `protocol/src/push.ts` (M1, ADR 0023).
//
// A push is a hint to sync. It carries no task title, no list name and no
// text of any kind, and nothing on screen is ever composed from it: a
// notification is written on the phone, from the replica, after the sync the
// push started (ADR 0012).

/// Which of Apple's two push services issued a device token. A build run from
/// Xcode gets a sandbox token; a TestFlight or App Store build gets a
/// production one. A token only works on the service that issued it.
public enum ApnsEnvironment: String, Codable, Sendable {
    case production
    case sandbox
}

/// `POST /devices/token`, as an iPhone sends it. The device it is filed under
/// comes from the access token, never from the body.
public struct RegisterDeviceRequest: Codable, Equatable, Sendable {
    /// The device token Apple issued this install, as lowercase hex.
    public var apnsToken: String
    public var apnsEnvironment: ApnsEnvironment

    public init(apnsToken: String, apnsEnvironment: ApnsEnvironment) {
        self.apnsToken = apnsToken
        self.apnsEnvironment = apnsEnvironment
    }

    /// From the bytes the system hands the app when it registers.
    public init(deviceToken: [UInt8], environment: ApnsEnvironment) {
        let digits = Array("0123456789abcdef")
        var hex = ""
        hex.reserveCapacity(deviceToken.count * 2)
        for byte in deviceToken {
            hex.append(digits[Int(byte >> 4)])
            hex.append(digits[Int(byte & 0x0f)])
        }
        self.init(apnsToken: hex, apnsEnvironment: environment)
    }
}

/// What a wake push carries besides Apple's own `aps` envelope: these three
/// keys and no others. `seq` is a decimal string, as it is on Android, where
/// the transport cannot carry a number (ADR 0003).
public struct WakePush: Codable, Equatable, Sendable {
    public static let syncType = "sync"

    public var type: String
    public var listId: String
    public var seq: String

    public init(listId: String, seq: Int) {
        type = Self.syncType
        self.listId = listId
        self.seq = String(seq)
    }

    /// Reads the fields out of a received push. Nil for anything that is not
    /// a wake this build understands, which costs nothing: it is ignored.
    public init?(type: String?, listId: String?, seq: String?) {
        guard type == Self.syncType, let listId, let seq, Int(seq) != nil else { return nil }
        self.type = Self.syncType
        self.listId = listId
        self.seq = seq
    }

    /// The change's seq, or nil when the string is not a whole number.
    public var sequence: Int? {
        Int(seq)
    }
}
