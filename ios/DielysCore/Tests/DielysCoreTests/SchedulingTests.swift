// When the engine runs: a burst of taps is one run, a failure is tried again
// later and later, and a tap during the wait tries at once. The web client's
// `request()` has the same rules; WorkManager keeps them on Android.
import Testing

@testable import DielysCore

@MainActor
@Suite("When a sync runs")
struct SchedulingTests {
    @Test("a tap asks for a drain, and the edit reaches the server")
    func drainOnRequest() async throws {
        let device = Device()
        let listId = device.repository.createList(title: "Groceries")
        try device.repository.addTask(to: listId, title: "Milk", atTop: false)

        device.engine.request(.drain)
        await device.settle()

        #expect(device.replica.pendingCount == 0)
        // A drain sends; it does not ask what is new.
        #expect(device.server.membershipsCalls == 0)
    }

    @Test("requests made while a run is going fold into one more run")
    func burstFolds() async {
        let device = Device()
        device.engine.request(.sync)
        device.engine.request(.sync)
        device.engine.request(.sync)
        device.engine.request(.sync)
        await device.settle()

        // The first run had not started when the others arrived, so one run answers all four.
        #expect(device.server.membershipsCalls == 1)
    }

    @Test("a sync asked for beside a drain is not lost to it")
    func syncBeatsDrain() async {
        let device = Device()
        device.engine.request(.sync)
        device.engine.request(.drain)
        await device.settle()

        #expect(device.server.membershipsCalls == 1)
    }

    @Test("a failure is tried again later, each wait twice the last, up to a minute")
    func backoff() async {
        let device = Device()
        device.server.offline = true

        device.engine.request(.sync)
        await device.settle()
        var waits: [Int] = []
        for _ in 0..<8 {
            guard let wait = device.timers.fire() else { break }
            waits.append(wait)
            await device.settle()
        }

        #expect(waits == [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000])
    }

    @Test("the wait is spread, so devices that failed together do not return together")
    func jitter() async {
        let server = FakeServer()
        server.offline = true
        let timers = ManualTimers()
        let engine = SyncEngine(replica: Replica(), api: server, timers: timers, jitter: { 0.5 })

        engine.request(.sync)
        for _ in 0..<50 { await Task.yield() }
        while engine.isRunning { await Task.yield() }

        #expect(timers.pending == [500])
    }

    @Test("once it works again, the next failure starts from a second")
    func successResetsBackoff() async {
        let device = Device()
        device.server.offline = true
        device.engine.request(.sync)
        await device.settle()
        device.timers.fire()
        await device.settle()
        #expect(device.timers.pending == [2000])

        device.server.offline = false
        device.timers.fire()
        await device.settle()
        #expect(device.timers.pending.isEmpty)

        device.server.offline = true
        device.engine.request(.sync)
        await device.settle()
        #expect(device.timers.pending == [1000])
    }

    @Test("a tap during the wait tries at once and calls the wait off")
    func requestCancelsTheWait() async throws {
        let device = Device()
        device.server.offline = true
        device.engine.request(.sync)
        await device.settle()
        #expect(device.timers.pending == [1000])

        device.server.offline = false
        device.engine.request(.sync)
        await device.settle()

        #expect(device.timers.pending.isEmpty)
        #expect(device.server.membershipsCalls == 1)
    }

    @Test("a retry is a full sync, even when what failed was a drain")
    func retryIsAFullSync() async throws {
        let device = Device()
        let listId = device.repository.createList(title: "Groceries")
        try device.repository.addTask(to: listId, title: "Milk", atTop: false)
        device.server.offline = true
        device.engine.request(.drain)
        await device.settle()

        device.server.offline = false
        device.timers.fire()
        await device.settle()

        #expect(device.replica.pendingCount == 0)
        #expect(device.server.membershipsCalls == 1)
    }

    @Test("a session that is over is not retried on a timer")
    func sessionExpiredDoesNotRetry() async {
        let device = Device()
        device.server.refuse = APIError(status: 401, code: "token-expired")

        device.engine.request(.sync)
        await device.settle()

        #expect(device.timers.pending.isEmpty)
    }

    @Test("stopping calls off the wait, and nothing is asked for afterwards")
    func stopCancels() async {
        let device = Device()
        device.server.offline = true
        device.engine.request(.sync)
        await device.settle()

        device.engine.stop()
        #expect(device.timers.pending.isEmpty)

        device.server.offline = false
        device.engine.request(.sync)
        await device.settle()
        #expect(device.server.membershipsCalls == 0)
    }

    @Test("a hint about a change already here asks for nothing")
    func hintAlreadyHere() async throws {
        let device = Device()
        let listId = device.repository.createList(title: "Groceries")
        _ = await device.engine.sync()
        let asked = device.server.changesCalls.count
        let memberships = device.server.membershipsCalls

        device.engine.hint(.listChanged(listId: listId, seq: device.replica.cursor(listId)))
        await device.settle()

        #expect(device.server.changesCalls.count == asked)
        #expect(device.server.membershipsCalls == memberships)
    }

    @Test("a hint about a newer change pulls that list, and a failed pull is retried by the run loop")
    func hintPullsAndRetries() async throws {
        let device = Device()
        let listId = device.repository.createList(title: "Groceries")
        _ = await device.engine.sync()
        device.theirTask("their-task", in: listId, TaskPatch(title: "Bread", position: "a5"))
        let memberships = device.server.membershipsCalls

        device.server.offline = true
        device.engine.hint(.listChanged(listId: listId, seq: 99))
        await device.settle()
        // The pull failed, the run loop took over and failed too: one wait standing.
        #expect(device.timers.pending == [1000])

        device.server.offline = false
        device.timers.fire()
        await device.settle()
        #expect(device.titles(in: listId) == ["Bread"])
        #expect(device.server.membershipsCalls == memberships + 1)
    }

    @Test("a hint this build does not understand is answered with a sync")
    func unknownHint() async {
        let device = Device()
        device.engine.hint(.unknown(type: "settings-changed"))
        await device.settle()
        #expect(device.server.membershipsCalls == 1)
    }
}

@MainActor
@Suite("The check underneath the account socket (ADR 0017)")
struct FreshnessTests {
    private final class World {
        var now: Int64 = 0
        var connected = false
        var visible = true
        var syncs = 0
    }

    private func make(_ world: World, _ timers: ManualTimers) -> Freshness {
        Freshness(
            timers: timers,
            sync: { world.syncs += 1 },
            connected: { world.connected },
            visible: { world.visible },
            now: { world.now }
        )
    }

    @Test("with no socket it syncs every twenty seconds")
    func fallback() {
        let world = World()
        let timers = ManualTimers()
        let freshness = make(world, timers)
        freshness.start()
        #expect(timers.pending == [Freshness.tickMilliseconds])

        world.now = 19_999
        timers.fire()
        #expect(world.syncs == 0)
        world.now = 20_000
        timers.fire()
        #expect(world.syncs == 1)
        world.now = 25_000
        timers.fire()
        #expect(world.syncs == 1)
    }

    @Test("with the socket up it only syncs every five minutes")
    func floor() {
        let world = World()
        world.connected = true
        let timers = ManualTimers()
        let freshness = make(world, timers)
        freshness.start()

        world.now = 299_999
        timers.fire()
        #expect(world.syncs == 0)
        world.now = 300_000
        timers.fire()
        #expect(world.syncs == 1)
    }

    @Test("nothing is asked while the app is not on screen")
    func hidden() {
        let world = World()
        world.visible = false
        let timers = ManualTimers()
        let freshness = make(world, timers)
        freshness.start()

        world.now = 600_000
        timers.fire()
        #expect(world.syncs == 0)
    }

    @Test("a sync asked for elsewhere starts the wait again")
    func noteSync() {
        let world = World()
        let timers = ManualTimers()
        let freshness = make(world, timers)
        freshness.start()

        world.now = 15_000
        freshness.noteSync()
        world.now = 30_000
        timers.fire()
        #expect(world.syncs == 0)
        world.now = 35_000
        timers.fire()
        #expect(world.syncs == 1)
    }

    @Test("stopping calls the timer off, and starting twice starts one")
    func stop() {
        let world = World()
        let timers = ManualTimers()
        let freshness = make(world, timers)
        freshness.start()
        freshness.start()
        #expect(timers.pending.count == 1)
        freshness.stop()
        #expect(timers.pending.isEmpty)
    }
}
