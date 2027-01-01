import Foundation

/// Something that went wrong in the app, as the API is told of it (decision 1390): what it was and
/// where, in names of the program's own, and the version it happened in. It is made only from the
/// cases of `What`, none of which takes words, so nothing a member saved or wrote can be in one.
nonisolated struct Fault: Codable, Hashable, Sendable {
    let kind: Kind
    let place: String
    let frame: String
    let version: String
    let build: String

    enum What {
        /// An answer the app could not read. Its route is told, never its address.
        case answer(_ method: String, _ path: [String])
        case text(Text)
        case library(Library)
        case change(Change)
        case share(Share)
        case crash(Spot?)
        case hang(Spot?)
    }

    /// A place in the app's own code: a file of the app's, and how far into it.
    struct Spot: Hashable, Sendable {
        enum File: String, CaseIterable, Sendable {
            case app = "InkAndWit"
            case share = "InkAndWitShare"
        }
        var file: File
        var offset: UInt32
    }

    init(_ what: What, in app: AppVersion = .this) {
        var spot: Spot?
        switch what {
        case .answer(let method, let path): (kind, place) = (.answer, Self.route(method, path))
        case .text(let text): (kind, place) = (.text, text.rawValue)
        case .library(let library): (kind, place) = (.library, library.rawValue)
        case .change(let change): (kind, place) = (.change, change.rawValue)
        case .share(let share): (kind, place) = (.share, share.rawValue)
        case .crash(let found): (kind, place, spot) = (.crash, "app", found)
        case .hang(let found): (kind, place, spot) = (.hang, "app", found)
        }
        frame = spot.map { "\($0.file.rawValue)+0x\(String($0.offset, radix: 16))" } ?? ""
        version = app.version
        build = app.build
    }

    /// The route of the contract a request was made to: what stands in the place of an id is left out.
    static func route(_ method: String, _ path: [String]) -> String {
        let found = routes.filter { route in
            let parts = route.split(whereSeparator: { $0 == " " || $0 == "/" })
            return parts.count == path.count + 1 && parts[0] == method
                && zip(parts.dropFirst(), path).allSatisfy { $0.hasPrefix("{") || $0 == $1 }
        }
        // `/entries/read` is its own route, beside `/entries/{id}`.
        return found.min { $0.count { $0 == "{" } < $1.count { $0 == "{" } } ?? "other"
    }
}

/// Keeps the faults of this phone until they can be sent, for the app and its share sheet together.
/// It does nothing until it is started, so the tests and the demo library report nothing.
final class Faults {
    static let shared = Faults()

    /// How many wait at most; beyond that the newest are left out.
    static let most = 20

    private var store: UserDefaults?
    private var carry: (([Fault]) async throws -> Void)?
    /// What was noted since the app began: a fault that comes again and again is told once.
    private var told: Set<Fault> = []
    private var isSending = false

    /// Both the app and the share sheet reach these settings.
    static var settings: UserDefaults? { UserDefaults(suiteName: AppEnvironment.group) }

    func start(_ store: UserDefaults?) { self.store = store }

    /// Says how faults are sent. Until then, and in the share sheet, they wait.
    func carry(_ carry: @escaping ([Fault]) async throws -> Void) { self.carry = carry }

    func note(_ what: Fault.What, in app: AppVersion = .this) {
        let fault = Fault(what, in: app)
        guard store != nil, told.insert(fault).inserted, waiting.count < Self.most else { return }
        waiting.append(fault)
        Task { await send() }
    }

    /// Sends what waits, as many as the day still allows.
    func send(now: Date = .now) async {
        guard let store, let carry, !isSending else { return }
        let day = Int(now.timeIntervalSince1970 / 86_400)
        let sent = store.integer(forKey: "faults.day") == day ? store.integer(forKey: "faults.sent") : 0
        let some = Array(waiting.prefix(Fault.aDay - sent))
        guard !some.isEmpty else { return }
        isSending = true
        defer { isSending = false }
        do {
            try await carry(some)
        } catch let failure as Failure where failure.isRefusal {
            // The API will not take them later either.
        } catch {
            return
        }
        store.set(day, forKey: "faults.day")
        store.set(sent + some.count, forKey: "faults.sent")
        // The share sheet may have added one meanwhile.
        waiting.removeAll { some.contains($0) }
    }

    private(set) var waiting: [Fault] {
        get {
            (store?.data(forKey: "faults")).flatMap {
                try? JSONDecoder().decode([Fault].self, from: $0)
            } ?? []
        }
        set { store?.set(try? JSONEncoder().encode(newValue), forKey: "faults") }
    }
}

extension API {
    func report(_ faults: [Fault]) async throws {
        try await run("POST", ["app-faults"], body: ["faults": faults])
    }
}
