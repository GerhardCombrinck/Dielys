// One signed-in account put together (`AppSession`), and what its
// notifications say (`ListNotifier`). Everything the phone would supply — a
// socket, a clock, the notification centre — is a fake here, so this is the
// app's behaviour between "it came to the front" and "it was woken", with no
// phone.
import Foundation
import Testing

@testable import DielysCore
@testable import DielysDesign
@testable import DielysRuntime
@testable import DielysStore

/// The notification centre: what was shown, and whether it is allowed at all.
@MainActor
final class FakePoster: NotificationPoster {
    var allowed = true
    private(set) var posted: [ListNotification] = []
    private(set) var cancelled: [String] = []

    func isAllowed() async -> Bool { allowed }
    func post(_ notification: ListNotification) async { posted.append(notification) }
    func cancel(listId: String) { cancelled.append(listId) }
}

/// Who is on each list, and how often that was asked.
@MainActor
final class FakeDirectory: MemberDirectory {
    struct Unreachable: Error {}

    var members: [ListMember] = [
        ListMember(userId: "me", email: "me@example.com", role: .owner),
        ListMember(userId: "user-partner", email: "anna@example.com", role: .member),
        ListMember(userId: "user-third", email: "ben.long-name@example.com", role: .member),
    ]
    var offline = false
    private(set) var asked = 0

    func members(of listId: String) async throws -> [ListMember] {
        asked += 1
        if offline { throw Unreachable() }
        return members
    }
}

@MainActor
@Suite("What a list's notification says (ADR 0012)")
struct ListNotifierTests {
    private let list = "list-shared"
    private let partner = "user-partner"

    private struct World {
        let device: Device
        let poster: FakePoster
        let directory: FakeDirectory
        let notifier: ListNotifier
    }

    /// A device on a shared, subscribed list it has caught up on, in the background.
    private func world(_ language: Language = .en, title: String = "Groceries") async -> World {
        let device = Device()
        device.replica.accountUserId = "me"
        device.theirList(list, title: title)
        device.server.share(list, notify: NotifyEvent.allCases)
        _ = await device.engine.sync()
        let poster = FakePoster()
        let directory = FakeDirectory()
        return World(
            device: device, poster: poster, directory: directory,
            notifier: ListNotifier(
                replica: device.replica, poster: poster, directory: directory,
                words: { Words(language) }))
    }

    @Test("one change is one line under the list's name, and is not shown twice")
    func oneChange() async {
        let world = await world()
        world.device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await world.device.engine.sync()

        await world.notifier.postPending()
        #expect(
            world.poster.posted == [
                ListNotification(listId: list, title: "Groceries", body: "anna added Milk", count: 1)
            ])

        // A sync that brought nothing new does not buzz again.
        _ = await world.device.engine.sync()
        await world.notifier.postPending()
        #expect(world.poster.posted.count == 1)
    }

    @Test("a second change rewrites the list's notification, newest first")
    func rewritten() async {
        let world = await world()
        world.device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await world.device.engine.sync()
        await world.notifier.postPending()

        world.device.theirTask("task-2", in: list, TaskPatch(title: "Bread"), by: "user-third")
        _ = await world.device.engine.sync()
        await world.notifier.postPending()

        #expect(world.poster.posted.count == 2)
        #expect(world.poster.posted.last?.body == "ben.long-name added Bread\nanna added Milk")
        #expect(world.poster.posted.last?.count == 2)
    }

    @Test("each kind of change has its own words")
    func kinds() async {
        let world = await world()
        for (id, title) in [("a", "Milk"), ("b", "Bread"), ("c", "Eggs")] {
            world.device.theirTask("task-\(id)", in: list, TaskPatch(title: title), by: "me")
        }
        _ = await world.device.engine.sync()

        world.device.theirTask("task-a", in: list, TaskPatch(done: true), by: partner)
        world.device.theirTask("task-b", in: list, TaskPatch(title: "Rye bread"), by: partner)
        world.device.theirTask(
            "task-c", in: list, TaskPatch(deletedAt: "2026-12-26T09:00:00.000Z"), by: partner)
        _ = await world.device.engine.sync()
        await world.notifier.postPending()

        #expect(
            world.poster.posted.last?.body
                == "anna deleted Eggs\nanna changed Rye bread\nanna ticked off Milk")
    }

    @Test("a line is read against the task as it is now")
    func asItIsNow() async {
        let world = await world()
        world.device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: "me")
        _ = await world.device.engine.sync()

        // Ticked, unticked, then renamed, all while the phone slept.
        world.device.theirTask("task-1", in: list, TaskPatch(done: true), by: partner)
        world.device.theirTask("task-1", in: list, TaskPatch(done: false), by: partner)
        world.device.theirTask("task-1", in: list, TaskPatch(title: "Oat milk"), by: partner)
        _ = await world.device.engine.sync()
        await world.notifier.postPending()

        #expect(world.poster.posted.last?.body == "anna changed Oat milk\nanna unticked Oat milk")
    }

    @Test("more than six lines end in how many more there are")
    func more() async {
        let world = await world()
        for index in 1...9 {
            world.device.theirTask(
                "task-\(index)", in: list, TaskPatch(title: "Item \(index)"), by: partner)
        }
        _ = await world.device.engine.sync()
        await world.notifier.postPending()

        let lines = world.poster.posted.last?.body.split(separator: "\n").map(String.init) ?? []
        #expect(lines.count == 7)
        #expect(lines.first == "anna added Item 9")
        #expect(lines[5] == "anna added Item 4")
        #expect(lines.last == "+3 more")
        #expect(world.poster.posted.last?.count == 9)
    }

    @Test("it speaks the language the person chose")
    func afrikaans() async {
        let world = await world(.af, title: "  ")
        world.device.theirTask("task-1", in: list, TaskPatch(title: "Melk"), by: partner)
        _ = await world.device.engine.sync()
        await world.notifier.postPending()

        #expect(world.poster.posted.last?.body == Words(.af).notifyLineAdded(who: "anna", item: "Melk"))
        // A list nobody has named yet still has something to be called.
        #expect(world.poster.posted.last?.title == Words(.af).untitledList)
    }

    @Test("somebody whose name cannot be found is Someone, and the notification still appears")
    func someone() async {
        let world = await world()
        world.directory.offline = true
        world.device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        world.device.theirTask("task-2", in: list, TaskPatch(title: "Bread"), by: "user-left")
        _ = await world.device.engine.sync()
        await world.notifier.postPending()
        #expect(world.poster.posted.last?.body == "Someone added Bread\nSomeone added Milk")
    }

    @Test("the members are asked for once, not for every notification")
    func namesAreKept() async {
        let world = await world()
        for index in 1...3 {
            world.device.theirTask(
                "task-\(index)", in: list, TaskPatch(title: "Item \(index)"), by: partner)
            _ = await world.device.engine.sync()
            await world.notifier.postPending()
        }
        #expect(world.poster.posted.count == 3)
        #expect(world.directory.asked == 1)
    }

    @Test("where notifications are not allowed nothing is shown, and nothing is kept for later")
    func notAllowed() async {
        let world = await world()
        world.poster.allowed = false
        world.device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await world.device.engine.sync()
        await world.notifier.postPending()

        #expect(world.poster.posted.isEmpty)
        // Not a wall of old news the day permission is granted.
        #expect(world.device.replica.activity(in: list).isEmpty)
    }

    @Test("a list unsubscribed since the change was recorded says nothing")
    func unsubscribed() async {
        let world = await world()
        world.device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await world.device.engine.sync()

        world.device.repository.setNotify(list, events: [])
        await world.notifier.postPending()

        #expect(world.poster.posted.isEmpty)
        #expect(world.device.replica.activity(in: list).isEmpty)
        #expect(world.poster.cancelled == [list])
    }

    @Test("opening the list takes its notification away and forgets what it said")
    func forget() async {
        let world = await world()
        world.device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await world.device.engine.sync()
        await world.notifier.postPending()

        world.notifier.forget(list)
        #expect(world.poster.cancelled == [list])
        #expect(world.device.replica.activity(in: list).isEmpty)

        // The next change starts a fresh one.
        world.device.theirTask("task-2", in: list, TaskPatch(title: "Bread"), by: partner)
        _ = await world.device.engine.sync()
        await world.notifier.postPending()
        #expect(world.poster.posted.last?.body == "anna added Bread")
    }

    @Test("two requests at once show it once")
    func once() async {
        let world = await world()
        world.device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await world.device.engine.sync()

        async let first: Void = world.notifier.postPending()
        async let second: Void = world.notifier.postPending()
        _ = await (first, second)
        #expect(world.poster.posted.count == 1)
    }

    @Test("a name is the part of the email before the @")
    func shortName() {
        #expect(ListNotifier.shortName("anna@example.com") == "anna")
        #expect(ListNotifier.shortName("no-at-sign") == "no-at-sign")
        #expect(ListNotifier.shortName("") == "")
    }
}

/// A phone, as far as a session can tell: a server, sockets, a clock, the
/// notification centre and a database file.
@MainActor
final class Phone {
    let server = FakeServer()
    let sockets = SocketWorld()
    let poster = FakePoster()
    let directory = FakeDirectory()
    let store: SQLiteStore
    var now: Int64 = 1_790_000_000_000
    var registered: [RegisterDeviceRequest] = []
    var failRegistration = false
    private var theirKeys = 0

    struct Unreachable: Error {}

    init() throws {
        store = try SQLiteStore(path: ":memory:")
    }

    func signIn(as userId: String = "me", device: String = "this-device") throws -> AppSession {
        let sockets = sockets
        let poster = poster
        return try AppSession(
            tokens: AuthTokens(
                accessToken: "access", refreshToken: "refresh", deviceId: device, userId: userId),
            store: store,
            environment: AppSession.Environment(
                sync: server,
                directory: directory,
                mintTicket: sockets.dependencies.mintTicket,
                openSocket: sockets.dependencies.open,
                registerPush: { [weak self] request in try await self?.register(request) },
                timers: { sockets.timers },
                poster: { poster },
                words: { Words(.en) },
                now: { [weak self] in self?.now ?? 0 }
            )
        )
    }

    private func register(_ request: RegisterDeviceRequest) throws {
        if failRegistration { throw Unreachable() }
        registered.append(request)
    }

    /// A shared list somebody else made, that this account hears everything about.
    func sharedList(_ id: String, title: String) {
        server.addMember(id, role: .member)
        server.share(id, notify: NotifyEvent.allCases)
        record(id, entity: id, .list(ListPatch(title: title)), by: "user-partner")
    }

    @discardableResult
    func partnerAdds(_ title: String, to listId: String) -> ChangeEnvelope {
        theirKeys += 1
        return record(
            listId, entity: "task-\(theirKeys)", .task(TaskPatch(title: title)), by: "user-partner")
    }

    @discardableResult
    private func record(
        _ listId: String, entity: String, _ patch: Mutation.Patch, by author: String
    ) -> ChangeEnvelope {
        theirKeys += 1
        return server.record(
            listId,
            Mutation(
                listId: listId, idempotencyKey: "their-key-\(theirKeys)",
                deviceId: "other-device", entityId: entity, patch: patch),
            author: author)
    }

    func settle(_ session: AppSession) async {
        for _ in 0..<50 { await Task.yield() }
        await session.engine.whenIdle()
        for _ in 0..<50 { await Task.yield() }
    }
}

@MainActor
@Suite("One signed-in account on a phone")
struct AppSessionTests {
    private let list = "list-shared"

    @Test("coming to the front syncs and starts listening")
    func becameActive() async throws {
        let phone = try Phone()
        phone.sharedList(list, title: "Groceries")
        let session = try phone.signIn()

        session.becameActive()
        await phone.settle(session)

        #expect(session.replica.list(list)?.list?.title == "Groceries")
        #expect(phone.sockets.sockets.map(\.path) == ["/auth/signals"])
        #expect(session.replica.isOnScreen)
    }

    @Test("coming to the front twice in the same moment is one sync")
    func sameMoment() async throws {
        let phone = try Phone()
        let session = try phone.signIn()

        session.becameActive()
        session.becameActive()
        await phone.settle(session)
        #expect(phone.server.membershipsCalls == 1)

        phone.now += 300
        session.becameActive()
        await phone.settle(session)
        #expect(phone.server.membershipsCalls == 2)
    }

    @Test("a tap is sent without anything else asking for it")
    func tapDrains() async throws {
        let phone = try Phone()
        let session = try phone.signIn()
        session.becameActive()
        await phone.settle(session)

        let id = session.repository.createList(title: "Hardware")
        await phone.settle(session)
        #expect(phone.server.changelogs[id]?.count == 1)
        #expect(session.replica.pendingCount == 0)
    }

    @Test("the socket opening is a reason to sync, and a signal pulls the list it names")
    func signals() async throws {
        let phone = try Phone()
        phone.sharedList(list, title: "Groceries")
        let session = try phone.signIn()
        session.becameActive()
        await phone.settle(session)
        let socket = try #require(phone.sockets.sockets.first)

        socket.onOpen?()
        await phone.settle(session)
        #expect(phone.server.membershipsCalls == 2)

        phone.partnerAdds("Milk", to: list)
        socket.onText?(#"{"type":"list-changed","listId":"list-shared","seq":2}"#)
        await phone.settle(session)
        #expect(session.replica.tasks(in: list).map(\.title) == ["Milk"])
        // Pulled by name, not by asking for everything again.
        #expect(phone.server.membershipsCalls == 2)
    }

    @Test("what changes while the app is on screen is not a notification")
    func onScreenIsNotNews() async throws {
        let phone = try Phone()
        phone.sharedList(list, title: "Groceries")
        let session = try phone.signIn()
        session.becameActive()
        await phone.settle(session)

        phone.partnerAdds("Milk", to: list)
        phone.now += 1000
        session.becameActive()
        await phone.settle(session)

        #expect(session.replica.tasks(in: list).count == 1)
        #expect(phone.poster.posted.isEmpty)
    }

    @Test("leaving the screen stops listening")
    func enteredBackground() async throws {
        let phone = try Phone()
        let session = try phone.signIn()
        session.becameActive()
        await phone.settle(session)
        let socket = try #require(phone.sockets.sockets.first)

        session.enteredBackground()
        #expect(socket.closed)
        #expect(!session.replica.isOnScreen)

        // And coming back listens again, on a new connection.
        phone.now += 1000
        session.becameActive()
        await phone.settle(session)
        #expect(phone.sockets.sockets.count == 2)
    }

    @Test("a wake in the background syncs, then says what somebody else did")
    func wake() async throws {
        let phone = try Phone()
        phone.sharedList(list, title: "Groceries")
        let session = try phone.signIn()
        session.becameActive()
        await phone.settle(session)
        session.enteredBackground()

        phone.partnerAdds("Milk", to: list)
        let changed = await session.wake()

        #expect(changed)
        // By the time `wake` returns, the notification is up: that is when
        // the app tells the system it has finished.
        #expect(
            phone.poster.posted == [
                ListNotification(listId: list, title: "Groceries", body: "anna added Milk", count: 1)
            ])

        // A wake that finds nothing says so, and shows nothing.
        let again = await session.wake()
        #expect(!again)
        #expect(phone.poster.posted.count == 1)
    }

    @Test("a wake on a phone that was never opened since sign-in does not announce history")
    func firstWakeIsQuiet() async throws {
        let phone = try Phone()
        phone.sharedList(list, title: "Groceries")
        phone.partnerAdds("Milk", to: list)
        let session = try phone.signIn()

        await session.wake()
        #expect(session.replica.tasks(in: list).count == 1)
        #expect(phone.poster.posted.isEmpty)
    }

    @Test("a wake with no network ends, and shows nothing")
    func wakeOffline() async throws {
        let phone = try Phone()
        let session = try phone.signIn()
        phone.server.offline = true

        let changed = await session.wake()
        #expect(!changed)
        #expect(phone.poster.posted.isEmpty)
        // The retry is waiting, for whenever the system next lets the app run.
        #expect(phone.sockets.timers.pending.count == 1)
    }

    @Test("opening a list takes its notification away")
    func opened() async throws {
        let phone = try Phone()
        phone.sharedList(list, title: "Groceries")
        let session = try phone.signIn()
        session.becameActive()
        await phone.settle(session)
        session.enteredBackground()
        phone.partnerAdds("Milk", to: list)
        await session.wake()

        session.opened(listId: list)
        #expect(phone.poster.cancelled == [list])
        #expect(session.replica.activity(in: list).isEmpty)
    }

    @Test("the account's data is there again after the app is closed and opened")
    func reopened() async throws {
        let phone = try Phone()
        phone.sharedList(list, title: "Groceries")
        let first = try phone.signIn()
        first.becameActive()
        await phone.settle(first)
        phone.server.offline = true
        first.repository.createList(title: "Written offline")
        await phone.settle(first)
        first.close(erase: false)

        let second = try phone.signIn()
        #expect(second.replica.allLists().count == 2)
        #expect(second.replica.pendingCount == 2)

        // And what was written offline is sent by the new session.
        phone.server.offline = false
        second.becameActive()
        await phone.settle(second)
        #expect(second.replica.pendingCount == 0)
    }

    @Test("another account signing in on the same phone sees none of the first one's lists")
    func anotherAccount() async throws {
        let phone = try Phone()
        phone.sharedList(list, title: "Groceries")
        let first = try phone.signIn()
        first.becameActive()
        await phone.settle(first)
        first.close(erase: false)

        let second = try phone.signIn(as: "somebody-else")
        #expect(second.replica.allLists().isEmpty)
        #expect(try phone.store.owner() == "somebody-else")
    }

    @Test("signing out leaves nothing on the phone and nothing running")
    func signedOut() async throws {
        let phone = try Phone()
        phone.sharedList(list, title: "Groceries")
        let session = try phone.signIn()
        session.becameActive()
        await phone.settle(session)
        let socket = try #require(phone.sockets.sockets.first)

        session.close(erase: true)

        #expect(socket.closed)
        #expect(try phone.store.owner() == nil)
        #expect(try phone.store.count("lists") == 0)

        // Nothing it is told afterwards does anything.
        let calls = phone.server.membershipsCalls
        session.becameActive()
        let woke = await session.wake()
        await phone.settle(session)
        #expect(!woke)
        #expect(phone.server.membershipsCalls == calls)
        #expect(phone.sockets.sockets.count == 1)
    }

    @Test("the server is told this phone's push token once, and again when it changes")
    func registersForPush() async throws {
        let phone = try Phone()
        let session = try phone.signIn()

        #expect(await session.registerForPush(deviceToken: [0x8a, 0x1f], environment: .production))
        #expect(await session.registerForPush(deviceToken: [0x8a, 0x1f], environment: .production))
        #expect(
            phone.registered == [
                RegisterDeviceRequest(apnsToken: "8a1f", apnsEnvironment: .production)
            ])

        #expect(await session.registerForPush(deviceToken: [0x00, 0xff], environment: .production))
        #expect(phone.registered.map(\.apnsToken) == ["8a1f", "00ff"])
    }

    @Test("a token the server could not be told is tried again the next time")
    func registrationRetried() async throws {
        let phone = try Phone()
        let session = try phone.signIn()

        phone.failRegistration = true
        #expect(await session.registerForPush(deviceToken: [0x8a], environment: .sandbox) == false)

        phone.failRegistration = false
        #expect(await session.registerForPush(deviceToken: [0x8a], environment: .sandbox))
        #expect(
            phone.registered == [RegisterDeviceRequest(apnsToken: "8a", apnsEnvironment: .sandbox)])
    }

    @Test("an open list hears a change as it happens, and catches up when it is behind")
    func listSocket() async throws {
        let phone = try Phone()
        phone.sharedList(list, title: "Groceries")
        let session = try phone.signIn()
        session.becameActive()
        await phone.settle(session)

        var statuses: [ListSocket.Status] = []
        let live = session.listSocket(for: list) { statuses.append($0) }
        live.start()
        await phone.settle(session)
        let socket = try #require(phone.sockets.sockets.last)
        #expect(socket.path == "/lists/list-shared/ws")
        socket.onOpen?()

        // Pushed down the socket.
        let change = phone.partnerAdds("Milk", to: list)
        let frame = String(decoding: try JSONEncoder().encode(change), as: UTF8.self)
        socket.onText?(#"{"type":"change","change":\#(frame)}"#)
        await phone.settle(session)
        #expect(session.replica.tasks(in: list).map(\.title) == ["Milk"])

        // The server says it is further on than this phone: pulled over HTTP.
        phone.partnerAdds("Bread", to: list)
        socket.onText?(#"{"type":"hello-ok","protocolVersion":2,"listId":"list-shared","maxSeq":3}"#)
        await phone.settle(session)
        #expect(session.replica.cursor(list) == 3)
        live.stop()
    }
}
