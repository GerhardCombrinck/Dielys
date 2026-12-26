// The clock the sync code waits on: a retry after a failure, the check
// underneath the account socket, a socket's ping. Behind an interface so a
// test can decide when time passes and nothing sleeps for real.

/// A wait that can be called off.
@MainActor
public protocol TimerHandle: AnyObject {
    func cancel()
}

@MainActor
public protocol Timers: AnyObject {
    /// Runs `work` once, `milliseconds` from now, unless cancelled first.
    func after(milliseconds: Int, _ work: @escaping @MainActor () -> Void) -> any TimerHandle
    /// Runs `work` every `milliseconds`, until cancelled.
    func every(milliseconds: Int, _ work: @escaping @MainActor () -> Void) -> any TimerHandle
}

/// The real clock: a task that sleeps.
@MainActor
public final class TaskTimers: Timers {
    public init() {}

    public func after(milliseconds: Int, _ work: @escaping @MainActor () -> Void) -> any TimerHandle {
        let handle = TaskTimer()
        handle.task = Task {
            try? await Task.sleep(nanoseconds: Self.nanoseconds(milliseconds))
            if Task.isCancelled { return }
            work()
        }
        return handle
    }

    public func every(milliseconds: Int, _ work: @escaping @MainActor () -> Void) -> any TimerHandle {
        let handle = TaskTimer()
        handle.task = Task {
            while true {
                try? await Task.sleep(nanoseconds: Self.nanoseconds(milliseconds))
                if Task.isCancelled { return }
                work()
            }
        }
        return handle
    }

    private static func nanoseconds(_ milliseconds: Int) -> UInt64 {
        UInt64(max(0, milliseconds)) * 1_000_000
    }
}

@MainActor
private final class TaskTimer: TimerHandle {
    var task: Task<Void, Never>?

    func cancel() {
        task?.cancel()
        task = nil
    }
}
