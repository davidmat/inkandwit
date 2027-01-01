import Foundation
import SQLite3

/// The system's SQLite, with only what the kept library asks of it (decision 1107).
nonisolated final class Database {
    enum Value {
        case text(String), number(Double), whole(Int), data(Data), null

        static func text(_ value: String?) -> Value { value.map { .text($0) } ?? .null }
    }

    struct Fault: Error {
        var code: Int32
        /// The file is no database any more, and never will be one again.
        var isDamaged: Bool { [SQLITE_CORRUPT, SQLITE_NOTADB].contains(code & 0xFF) }
        /// What is in the file is what is wrong, so opening it again would end the same way.
        var isOfTheFile: Bool {
            isDamaged || [SQLITE_ERROR, SQLITE_CONSTRAINT, SQLITE_MISMATCH].contains(code & 0xFF)
        }
    }

    /// One row of an answer, read by the place of a column.
    struct Row {
        fileprivate let statement: OpaquePointer

        func text(_ column: Int32) -> String {
            sqlite3_column_text(statement, column).map { String(cString: $0) } ?? ""
        }

        func number(_ column: Int32) -> Double { sqlite3_column_double(statement, column) }
        func whole(_ column: Int32) -> Int { Int(sqlite3_column_int64(statement, column)) }
        func isNull(_ column: Int32) -> Bool {
            sqlite3_column_type(statement, column) == SQLITE_NULL
        }

        func data(_ column: Int32) -> Data {
            guard let bytes = sqlite3_column_blob(statement, column) else { return Data() }
            return Data(bytes: bytes, count: Int(sqlite3_column_bytes(statement, column)))
        }
    }

    private var handle: OpaquePointer?
    private var isTogether = false
    /// Statements that were asked before, ready to be asked again: reading a page of changes asks
    /// the same few hundreds of times.
    private var ready: [String: OpaquePointer] = [:]
    private static let mostReady = 64

    /// `:memory:` makes one that is gone with the app.
    /// `damaged` opens a file that is no whole database any more, to read out of it what it still says.
    init(path: String, damaged: Bool = false) throws {
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
        let code = sqlite3_open_v2(path, &handle, flags, nil)
        guard code == SQLITE_OK else {
            sqlite3_close_v2(handle)
            handle = nil
            throw Fault(code: code)
        }
        if damaged {
            // What it says of its own tables is taken as it comes.
            try script("PRAGMA writable_schema = ON; PRAGMA cell_size_check = ON;")
            return
        }
        try script(
            """
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA secure_delete = ON;
            PRAGMA busy_timeout = 2000;
            """)
    }

    deinit {
        for statement in ready.values { sqlite3_finalize(statement) }
        sqlite3_close_v2(handle)
    }

    /// Statements without values, one after the other.
    func script(_ sql: String) throws {
        let code = sqlite3_exec(handle, sql, nil, nil, nil)
        guard code == SQLITE_OK else { throw Fault(code: code) }
    }

    func run(_ sql: String, _ values: Value...) throws {
        _ = try ask(sql, values) { _ in }
    }

    func rows<Found>(_ sql: String, _ values: Value..., read: (Row) throws -> Found) throws
        -> [Found]
    {
        try ask(sql, values, read)
    }

    func ask<Found>(_ sql: String, _ values: [Value], _ read: (Row) throws -> Found) throws
        -> [Found]
    {
        let statement = try statement(sql)
        defer { putBack(statement, sql) }
        for (index, value) in values.enumerated() {
            let code = bind(value, to: statement, at: Int32(index + 1))
            guard code == SQLITE_OK else { throw Fault(code: code) }
        }
        var found: [Found] = []
        while true {
            let code = sqlite3_step(statement)
            if code == SQLITE_DONE { return found }
            guard code == SQLITE_ROW else { throw Fault(code: code) }
            found.append(try read(Row(statement: statement)))
        }
    }

    /// The one that is ready, which is then nobody else's until it is put back.
    private func statement(_ sql: String) throws -> OpaquePointer {
        if let held = ready.removeValue(forKey: sql) { return held }
        var prepared: OpaquePointer?
        let code = sqlite3_prepare_v2(handle, sql, -1, &prepared, nil)
        guard code == SQLITE_OK, let prepared else { throw Fault(code: code) }
        return prepared
    }

    private func putBack(_ statement: OpaquePointer, _ sql: String) {
        guard ready.count < Self.mostReady, ready[sql] == nil else {
            sqlite3_finalize(statement)
            return
        }
        // It holds no row open, and none of the values it was given.
        sqlite3_reset(statement)
        sqlite3_clear_bindings(statement)
        ready[sql] = statement
    }

    private func bind(_ value: Value, to statement: OpaquePointer, at place: Int32) -> Int32 {
        // SQLite takes a copy: what Swift lends here is gone when the call returns.
        let copied = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        switch value {
        case .text(let text): return sqlite3_bind_text(statement, place, text, -1, copied)
        case .number(let number): return sqlite3_bind_double(statement, place, number)
        case .whole(let whole): return sqlite3_bind_int64(statement, place, Int64(whole))
        case .null: return sqlite3_bind_null(statement, place)
        case .data(let data):
            return data.withUnsafeBytes { bytes in
                sqlite3_bind_blob64(
                    statement, place, bytes.baseAddress, sqlite3_uint64(bytes.count), copied)
            }
        }
    }

    /// All of it is written, or none of it. Inside another, it is a part of that one.
    func together<Done>(_ work: () throws -> Done) throws -> Done {
        if isTogether { return try work() }
        try script("BEGIN IMMEDIATE")
        isTogether = true
        defer { isTogether = false }
        do {
            let done = try work()
            try script("COMMIT")
            return done
        } catch {
            try? script("ROLLBACK")
            throw error
        }
    }
}
