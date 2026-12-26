// F4: every fixture this client reads must decode into its wire type and
// encode back to the same JSON, compared by meaning. The TypeScript and Kotlin
// suites run the same check against the same files, which is what fails a
// build when one client's reading of the contract drifts.
//
// A fixture nobody has decided about fails here: every directory is either
// read below or named with the reason it is not, and every auth fixture is read.
import Foundation
import Testing

@testable import DielysCore

@Suite("Wire fixtures round-trip (F4)")
struct WireFixtureTests {
    /// What comes back when `path` is decoded as `type` and encoded again.
    private func roundTrip<T: Codable>(_ type: T.Type, _ path: String) throws -> JSONValue {
        let value = try JSONDecoder().decode(T.self, from: Fixtures.data(path))
        return try JSONValue.encoding(value)
    }

    @Test("every fixture directory is accounted for")
    func directories() {
        #expect(
            Fixtures.entries() == [
                "auth",  // read below
                "changes",  // read below
                "messages",  // read below
                "positions.json",  // PositionTests
                "push",  // read below: the iPhone's two, and Android's by name
                "scenarios",  // ScenarioTests
                "signals",  // read below
                "voice",  // voice input is switched off, and was never on this client
            ]
        )
    }

    @Test("a change", arguments: Fixtures.names(in: "changes"))
    func change(_ file: String) throws {
        let path = "changes/\(file)"
        #expect(try roundTrip(ChangeEnvelope.self, path) == Fixtures.json(path))
    }

    @Test("has change and message fixtures")
    func hasFixtures() {
        #expect(!Fixtures.names(in: "changes").isEmpty)
        #expect(!Fixtures.names(in: "messages").isEmpty)
        #expect(!Fixtures.names(in: "signals").isEmpty)
    }

    @Test("a message", arguments: Fixtures.names(in: "messages"))
    func message(_ file: String) throws {
        let path = "messages/\(file)"
        let raw = try Fixtures.json(path)
        let type = raw["type"]?.string ?? ""
        let back: JSONValue
        switch type {
        case "hello": back = try roundTrip(ClientHello.self, path)
        case "hello-ok": back = try roundTrip(ServerHelloOk.self, path)
        case "hello-error": back = try roundTrip(ServerHelloError.self, path)
        case "catch-up": back = try roundTrip(CatchUpRequest.self, path)
        case "catch-up-response": back = try roundTrip(CatchUpResponse.self, path)
        case "change": back = try roundTrip(ChangeMessage.self, path)
        case "ack": back = try roundTrip(MutationAck.self, path)
        case "mutate": back = try roundTrip(Mutation.self, path)
        case "error": back = try roundTrip(ServerError.self, path)
        default: throw TestFailure("\(file) has a type this client has no wire type for: \(type)")
        }
        #expect(back == raw)
    }

    @Test(
        "what the server sends is told apart by its type",
        arguments: Fixtures.names(in: "messages")
    )
    func serverMessage(_ file: String) throws {
        let path = "messages/\(file)"
        let type = try Fixtures.json(path)["type"]?.string ?? ""
        // What a client sends is not a server message.
        if ["hello", "catch-up", "mutate"].contains(type) { return }
        let message = try JSONDecoder().decode(ServerMessage.self, from: Fixtures.data(path))
        if case .unknown = message {
            Issue.record("\(file) decoded as an unknown message")
        }
    }

    @Test("a signal", arguments: Fixtures.names(in: "signals"))
    func signal(_ file: String) throws {
        let path = "signals/\(file)"
        #expect(try roundTrip(AccountSignal.self, path) == Fixtures.json(path))
        let signal = try JSONDecoder().decode(AccountSignal.self, from: Fixtures.data(path))
        if case .unknown = signal {
            Issue.record("\(file) decoded as an unknown signal")
        }
    }

    @Test("every push fixture is accounted for")
    func pushFixtures() {
        #expect(
            Fixtures.names(in: "push") == [
                "register-device-apns.json",  // read below
                "register-device-fcm.json",  // what Android sends; not this client's
                "sync-wake-apns.json",  // read below
                "sync-wake.json",  // Android's, held to the same hint below
            ]
        )
    }

    @Test("registering this phone for push says what the fixture says (ADR 0023)")
    func registerDevice() throws {
        let path = "push/register-device-apns.json"
        #expect(try roundTrip(RegisterDeviceRequest.self, path) == Fixtures.json(path))

        // From the bytes the system hands the app: lowercase hex, two digits a byte.
        let request = RegisterDeviceRequest(
            deviceToken: [0x8a, 0x1f, 0x00, 0x0d, 0xff], environment: .sandbox)
        #expect(request.apnsToken == "8a1f000dff")
        #expect(
            try JSONValue.encoding(request)
                == .object([
                    "apnsToken": .string("8a1f000dff"), "apnsEnvironment": .string("sandbox"),
                ]))
    }

    @Test("a wake push is read as a hint and nothing more (M1)")
    func wakePush() throws {
        let apple = try JSONDecoder().decode(
            WakePush.self, from: Fixtures.data("push/sync-wake-apns.json"))
        #expect(apple.type == WakePush.syncType)
        #expect(apple.sequence == 7)

        // Apple's envelope is not part of the hint: what is left is exactly
        // what Android is sent.
        let android = try JSONDecoder().decode(
            WakePush.self, from: Fixtures.data("push/sync-wake.json"))
        #expect(apple == android)
        #expect(try JSONValue.encoding(apple) == Fixtures.json("push/sync-wake.json"))

        guard case .object(let fields) = try Fixtures.json("push/sync-wake-apns.json") else {
            Issue.record("the fixture is not an object")
            return
        }
        #expect(fields.keys.sorted() == ["aps", "listId", "seq", "type"])
        #expect(fields["aps"] == .object(["content-available": .number(1)]))
    }

    @Test("a push that is not a wake this build knows is ignored")
    func notAWake() {
        #expect(WakePush(type: "sync", listId: "list-1", seq: "7")?.sequence == 7)
        #expect(WakePush(type: "promo", listId: "list-1", seq: "7") == nil)
        #expect(WakePush(type: "sync", listId: nil, seq: "7") == nil)
        #expect(WakePush(type: "sync", listId: "list-1", seq: "seven") == nil)
        #expect(WakePush(type: nil, listId: nil, seq: nil) == nil)
    }

    @Test("the account's fixtures")
    func auth() throws {
        var read: Set<String> = []
        func check<T: Codable>(_ type: T.Type, _ file: String) throws {
            let path = "auth/\(file)"
            #expect(try roundTrip(type, path) == Fixtures.json(path), "\(file)")
            read.insert(file)
        }
        try check(MembershipsResponse.self, "memberships-response.json")
        try check(SetListNotifyRequest.self, "set-list-notify-request.json")
        try check(WsTicketResponse.self, "ws-ticket-response.json")
        try check(PasswordStatusResponse.self, "password-status-response.json")
        try check(RequestMagicLinkRequest.self, "request-magic-link-set-password.json")
        try check(SetPasswordRequest.self, "set-password-request.json")
        try check(VerifyMagicCodeRequest.self, "verify-magic-code-with-password.json")

        // A new file under `fixtures/auth/` fails here until it is read above.
        #expect(Set(Fixtures.names(in: "auth")) == read)
    }
}

@Suite("What this build does not know is ignored, not refused (F2)")
struct AdditiveChangeTests {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    @Test("a field this build has never heard of")
    func unknownField() throws {
        let task = try decode(
            TaskItem.self,
            """
            {"id":"t","listId":"l","title":"Milk","done":false,"starred":false,"position":"a0",
             "deletedAt":null,"updatedAt":"2026-09-08T09:00:00.000Z","colour":"red"}
            """
        )
        #expect(task.title == "Milk")
    }

    @Test("a list stored before it could be archived is not archived")
    func listWithoutArchived() throws {
        let list = try decode(
            TaskList.self,
            """
            {"id":"l","title":"Groceries","backgroundPhotoUrl":null,"deletedAt":null,
             "updatedAt":"2026-09-08T09:00:00.000Z"}
            """
        )
        #expect(list.archived == false)
    }

    @Test("a kind of notification this build does not know is dropped, not the membership")
    func unknownNotifyEvent() throws {
        let membership = try decode(
            Membership.self,
            """
            {"listId":"l","role":"member","position":null,"memberCount":2,"maxSeq":4,
             "notify":["added","reacted"]}
            """
        )
        #expect(membership.notify == [.added])
    }

    @Test("a membership from a server that sends no notification choice")
    func membershipWithoutNotify() throws {
        let membership = try decode(
            Membership.self,
            #"{"listId":"l","role":"owner","position":"a0","memberCount":1,"maxSeq":null}"#
        )
        #expect(membership.notify.isEmpty)
        #expect(membership.maxSeq == nil)
    }

    @Test("a kind of signal this build does not know is still a hint")
    func unknownSignal() throws {
        #expect(try decode(AccountSignal.self, #"{"type":"settings-changed"}"#) == .unknown(type: "settings-changed"))
    }

    @Test("a kind of server message this build does not know")
    func unknownServerMessage() throws {
        #expect(try decode(ServerMessage.self, #"{"type":"presence"}"#) == .unknown(type: "presence"))
    }

    @Test("an optional request field is left out, not sent as null")
    func optionalRequestFieldIsLeftOut() throws {
        #expect(
            try JSONValue.encoding(RequestMagicLinkRequest(email: "anna@example.com"))
                == .object(["email": .string("anna@example.com")])
        )
        #expect(
            try JSONValue.encoding(SetPasswordRequest(password: "a long enough one"))
                == .object(["password": .string("a long enough one")])
        )
        #expect(try JSONValue.encoding(SyncSettingsPatch(enabled: false)) == .object(["enabled": .bool(false)]))
    }

    @Test("a patch names only the fields it changes (F5.4)")
    func patchLeavesOutWhatItDoesNotChange() throws {
        let patch = try JSONValue.encoding(TaskPatch(done: true))
        #expect(patch == .object(["done": .bool(true)]))
    }

    @Test("an entity always writes its tombstone field, as null when not deleted")
    func entityWritesNull() throws {
        let task = TaskItem(
            id: "t",
            listId: "l",
            title: "Milk",
            done: false,
            starred: false,
            position: "a0",
            deletedAt: nil,
            updatedAt: "2026-09-08T09:00:00.000Z"
        )
        #expect(try JSONValue.encoding(task)["deletedAt"] == .null)
    }
}
