// Where the replica survives the app being closed: one SQLite file.
//
// One `write` is one transaction, which is the whole of what `Persistence`
// promises: an entity and its outbox row commit together (F5.7), and a cursor
// moves in the same commit as the change it covers (F5.8). A phone that dies
// mid-write comes back with all of a batch or none of it.
//
// Lists, tasks and outbox rows are kept as the JSON the replica already
// encodes, one row each, under the columns needed to find them. The replica
// reads everything into memory at start and never queries, so a column per
// field would be a schema to migrate for nothing.
//
// The file belongs to one account. Opening it for another erases it first, so
// a phone handed to somebody else never shows them the first person's lists.
import CSQLite
import DielysCore
import Foundation

public struct SQLiteError: Error, Equatable, CustomStringConvertible {
    public let code: Int32
    public let message: String

    public var description: String {
        "sqlite \(code): \(message)"
    }
}

@MainActor
public final class SQLiteStore: Persistence {
    /// Raised when the tables change shape. Read from and written to the
    /// file's `user_version`.
    static let schemaVersion: Int32 = 1

    private let connection: Connection
    /// A write that failed. The replica cannot be told (a tap has already
    /// been shown as done), so the app is: it should say so and stop.
    public var onWriteFailed: (@MainActor (any Error) -> Void)?

    /// Opens the file at `path`, making it and its tables when they are not
    /// there. `":memory:"` is a database that lives as long as this object.
    public init(path: String) throws {
        connection = try Connection(path: path)
        // Durable across a crash of the app, and a reader never blocks the writer.
        try connection.run("PRAGMA journal_mode = WAL")
        try connection.run("PRAGMA synchronous = NORMAL")
        try migrate()
    }

    private func migrate() throws {
        let version = try connection.query("PRAGMA user_version") { $0.int(0) }.first ?? 0
        if version >= Self.schemaVersion { return }
        try connection.transaction {
            try connection.run(
                """
                CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS lists (id TEXT PRIMARY KEY, json BLOB NOT NULL);
                CREATE TABLE IF NOT EXISTS tasks (
                  id TEXT PRIMARY KEY, list_id TEXT NOT NULL, json BLOB NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_tasks_list ON tasks (list_id);
                CREATE TABLE IF NOT EXISTS cursors (list_id TEXT PRIMARY KEY, cursor INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS outbox (
                  key TEXT PRIMARY KEY, seq INTEGER NOT NULL, json BLOB NOT NULL
                );
                CREATE TABLE IF NOT EXISTS activity (
                  key TEXT PRIMARY KEY, list_id TEXT NOT NULL, json BLOB NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_activity_list ON activity (list_id);
                PRAGMA user_version = \(Self.schemaVersion);
                """
            )
        }
    }

    /// Whose data the file holds, or nil for a file nobody has signed in to.
    public func owner() throws -> String? {
        try connection.query("SELECT value FROM meta WHERE key = 'owner'") { $0.text(0) }.first
    }

    /// Everything stored for `userId`. A file that holds somebody else's data,
    /// or nobody's, is emptied and given to `userId` first.
    public func load(owner userId: String) throws -> ReplicaData {
        if try owner() != userId {
            try connection.transaction {
                try clear()
                try connection.run("INSERT INTO meta (key, value) VALUES ('owner', ?)", [.text(userId)])
            }
            return ReplicaData()
        }
        let decoder = JSONDecoder()
        return ReplicaData(
            lists: try connection.query("SELECT json FROM lists") {
                try decoder.decode(LocalList.self, from: $0.blob(0))
            },
            tasks: try connection.query("SELECT json FROM tasks") {
                try decoder.decode(TaskItem.self, from: $0.blob(0))
            },
            cursors: try connection.query("SELECT list_id, cursor FROM cursors") {
                ListCursor(listId: $0.text(0), cursor: Int($0.int64(1)))
            },
            outbox: try connection.query("SELECT json FROM outbox ORDER BY seq") {
                try decoder.decode(OutboxRow.self, from: $0.blob(0))
            },
            activity: try connection.query("SELECT json FROM activity") {
                try decoder.decode(ActivityLine.self, from: $0.blob(0))
            }
        )
    }

    /// Signed out: nothing of the account is left in the file.
    public func erase() throws {
        try connection.transaction { try clear() }
    }

    private func clear() throws {
        for table in ["meta", "lists", "tasks", "cursors", "outbox", "activity"] {
            try connection.run("DELETE FROM \(table)")
        }
    }

    public func write(_ batch: WriteBatch) {
        if batch.isEmpty { return }
        do {
            try connection.transaction { try apply(batch) }
        } catch {
            onWriteFailed?(error)
        }
    }

    private func apply(_ batch: WriteBatch) throws {
        let encoder = JSONEncoder()
        for list in batch.putLists {
            try connection.run(
                "INSERT INTO lists (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json",
                [.text(list.id), .blob(try encoder.encode(list))]
            )
        }
        for task in batch.putTasks {
            try connection.run(
                """
                INSERT INTO tasks (id, list_id, json) VALUES (?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET list_id = excluded.list_id, json = excluded.json
                """,
                [.text(task.id), .text(task.listId), .blob(try encoder.encode(task))]
            )
        }
        for cursor in batch.putCursors {
            try connection.run(
                """
                INSERT INTO cursors (list_id, cursor) VALUES (?, ?)
                ON CONFLICT(list_id) DO UPDATE SET cursor = excluded.cursor
                """,
                [.text(cursor.listId), .integer(Int64(cursor.cursor))]
            )
        }
        for row in batch.putOutbox {
            try connection.run(
                """
                INSERT INTO outbox (key, seq, json) VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET seq = excluded.seq, json = excluded.json
                """,
                [.text(row.key), .integer(Int64(row.seq)), .blob(try encoder.encode(row))]
            )
        }
        for key in batch.deleteOutbox {
            try connection.run("DELETE FROM outbox WHERE key = ?", [.text(key)])
        }
        // Cleared before written, as the batch says: a list cleared and then
        // written to in one batch keeps what was written after.
        for listId in batch.clearActivity {
            try connection.run("DELETE FROM activity WHERE list_id = ?", [.text(listId)])
        }
        for line in batch.putActivity {
            try connection.run(
                """
                INSERT INTO activity (key, list_id, json) VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET json = excluded.json
                """,
                [.text(line.key), .text(line.listId), .blob(try encoder.encode(line))]
            )
        }
        // Last, as the replica means it: a list forgotten in the same batch
        // that wrote to it stays forgotten.
        for listId in batch.forgetLists {
            try connection.run("DELETE FROM activity WHERE list_id = ?", [.text(listId)])
            try connection.run("DELETE FROM lists WHERE id = ?", [.text(listId)])
            try connection.run("DELETE FROM cursors WHERE list_id = ?", [.text(listId)])
            try connection.run("DELETE FROM tasks WHERE list_id = ?", [.text(listId)])
        }
    }
}

// What the tests ask the file directly.
extension SQLiteStore {
    func count(_ table: String) throws -> Int {
        Int(try connection.query("SELECT COUNT(*) FROM \(table)") { $0.int64(0) }.first ?? 0)
    }

    func schemaVersion() throws -> Int32 {
        try connection.query("PRAGMA user_version") { $0.int(0) }.first ?? 0
    }

    /// Makes the next write to the outbox fail, to show a batch is all or nothing.
    func breakOutbox() throws {
        try connection.run(
            "CREATE TRIGGER broken BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'broken'); END"
        )
    }
}

/// A value bound to a `?` in a statement.
enum Binding {
    case text(String)
    case integer(Int64)
    case blob(Data)
}

/// One row of a result, read by column.
struct Row {
    fileprivate let statement: OpaquePointer

    func int(_ column: Int32) -> Int32 {
        sqlite3_column_int(statement, column)
    }

    func int64(_ column: Int32) -> Int64 {
        sqlite3_column_int64(statement, column)
    }

    func text(_ column: Int32) -> String {
        guard let text = sqlite3_column_text(statement, column) else { return "" }
        return String(cString: text)
    }

    func blob(_ column: Int32) -> Data {
        let count = Int(sqlite3_column_bytes(statement, column))
        guard count > 0, let bytes = sqlite3_column_blob(statement, column) else { return Data() }
        return Data(bytes: bytes, count: count)
    }
}

/// The open database. Only ever used from the main actor, through
/// `SQLiteStore`; it is its own class so that closing the file does not depend
/// on which thread lets go of the store last.
final class Connection: @unchecked Sendable {
    private let handle: OpaquePointer
    /// SQLite must copy what it is given: the Swift value is gone by the time the statement runs.
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    init(path: String) throws {
        var opened: OpaquePointer?
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
        let code = sqlite3_open_v2(path, &opened, flags, nil)
        guard code == SQLITE_OK, let opened else {
            let message = opened.map { String(cString: sqlite3_errmsg($0)) } ?? "could not open"
            if let opened { sqlite3_close_v2(opened) }
            throw SQLiteError(code: code, message: message)
        }
        handle = opened
        // Another process holding the file (a share or notification extension,
        // one day) is waited for, briefly, not failed on.
        sqlite3_busy_timeout(handle, 2000)
    }

    deinit {
        sqlite3_close_v2(handle)
    }

    private func failure(_ code: Int32) -> SQLiteError {
        SQLiteError(code: code, message: String(cString: sqlite3_errmsg(handle)))
    }

    /// Runs one statement with bindings, or several without.
    func run(_ sql: String, _ bindings: [Binding] = []) throws {
        if bindings.isEmpty {
            let code = sqlite3_exec(handle, sql, nil, nil, nil)
            guard code == SQLITE_OK else { throw failure(code) }
            return
        }
        _ = try query(sql, bindings) { _ in () }
    }

    /// Runs a statement and reads every row it answers.
    func query<T>(_ sql: String, _ bindings: [Binding] = [], _ read: (Row) throws -> T) throws -> [T] {
        var prepared: OpaquePointer?
        let code = sqlite3_prepare_v2(handle, sql, -1, &prepared, nil)
        guard code == SQLITE_OK, let statement = prepared else { throw failure(code) }
        defer { sqlite3_finalize(statement) }

        for (index, binding) in bindings.enumerated() {
            let at = Int32(index + 1)
            let bound: Int32
            switch binding {
            case .text(let value):
                bound = sqlite3_bind_text(statement, at, value, -1, Self.transient)
            case .integer(let value):
                bound = sqlite3_bind_int64(statement, at, value)
            case .blob(let value):
                bound = value.withUnsafeBytes { bytes in
                    sqlite3_bind_blob(statement, at, bytes.baseAddress, Int32(bytes.count), Self.transient)
                }
            }
            guard bound == SQLITE_OK else { throw failure(bound) }
        }

        var rows: [T] = []
        while true {
            let step = sqlite3_step(statement)
            if step == SQLITE_DONE { return rows }
            guard step == SQLITE_ROW else { throw failure(step) }
            rows.append(try read(Row(statement: statement)))
        }
    }

    /// All of `body`, or none of it.
    func transaction(_ body: () throws -> Void) throws {
        try run("BEGIN IMMEDIATE")
        do {
            try body()
            try run("COMMIT")
        } catch {
            try? run("ROLLBACK")
            throw error
        }
    }
}
