// F4: every fixture this client reads must decode into its wire type and
// encode back to the same JSON, compared by meaning. The TypeScript and Kotlin
// suites run the same check against the same files, which is what fails a
// build when one client's reading of the contract drifts.
//
// A fixture nobody has decided about fails here: every directory and every
// auth fixture is either read below or named as not read yet, with the reason.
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
                "auth",  // read below, in part
                "changes",  // read below
                "messages",  // read below
                "positions.json",  // PositionTests
                "push",  // the Android wake push; the iPhone's is not designed yet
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

    /// Sign-in and passwords come with the screens that use them.
    private static let authNotReadYet: Set<String> = [
        "password-status-response.json",
        "request-magic-link-set-password.json",
        "set-password-request.json",
        "verify-magic-code-with-password.json",
    ]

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

        #expect(Set(Fixtures.names(in: "auth")) == read.union(Self.authNotReadYet))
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
