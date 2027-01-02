import Foundation
import Observation

/// What another app shared.
nonisolated enum Shared: Equatable, Sendable {
    /// A link, with the page when it was shared from Safari.
    case page(url: String, html: String?)
    case file(URL, UploadKind)
    case otherFile
    case nothing

    var isPage: Bool {
        if case .page = self { return true }
        return false
    }
}

/// One share: saves what was shared, says what became of it, and then files what was saved when the
/// member asks (a shelf, a Collection, a note).
@Observable
final class ShareModel {
    enum State: Equatable {
        case saving
        case saved(String)
        case waiting
        case refused(String)
    }

    struct Saved: Equatable {
        var id: String
        var shelf: Shelf
    }

    private(set) var state = State.saving
    /// How many things are shared, and how many of them wait on the phone.
    private(set) var count = 1
    private(set) var waits = 0
    /// What was saved, which can be filed here.
    private(set) var items: [Saved]
    private(set) var isFiling = false
    /// Why what the member asked afterwards was not done. What was saved stays saved.
    private(set) var trouble: String?
    private(set) var collections: [ListedCollection]?
    /// The member is choosing something, so the sheet stays.
    var isHeld = false
    private var isFiled = false

    private let api: API
    private let waiting: Waiting?
    private let isAllowed: Bool

    init(
        api: API = API(), token: String? = SessionStore().read(),
        isAllowed: Bool = Permission().isGiven, waiting: Waiting? = Waiting.shared,
        state: State = .saving, items: [Saved] = []
    ) {
        self.api = api
        self.waiting = waiting
        self.isAllowed = isAllowed
        self.state = state
        self.items = items
        api.token = token
    }

    /// A link by itself. Any other address is no page to save.
    func save(_ link: URL) async {
        let isPage = ["http", "https"].contains(link.scheme?.lowercased())
        await save(isPage ? .page(url: link.absoluteString, html: nil) : .nothing)
    }

    func save(_ shared: Shared) async { await save([shared]) }

    func save(_ things: [Shared]) async {
        guard api.token != nil else {
            #if DEBUG
                handed = things.map(Self.contents).joined(separator: "\n")
            #endif
            state = .refused(String(localized: "Open Ink & Wit and sign in first, then try again."))
            return
        }
        guard isAllowed else {
            state = .refused(
                String(localized: "Open Ink & Wit and allow it to use AI first, then try again."))
            return
        }
        count = things.count
        waits = 0
        items = []
        var failures: [String] = []
        /// Something waits because the API no longer speaks with this version.
        var isTooOld = false
        for shared in things {
            do {
                items.append(try await send(shared))
            } catch let failure as Failure {
                if failure.isOffline || failure.isTooOld, keep(shared) {
                    waits += 1
                    isTooOld = isTooOld || failure.isTooOld
                } else if failure.isTooOld {
                    failures.append(String(localized: "Update Ink & Wit in the App Store, then try again."))
                } else if failure.status == 401 {
                    failures.append(
                        String(localized: "Your sign-in ended. Open Ink & Wit and sign in, then try again."))
                } else {
                    failures.append(failure.words)
                    note(failure, of: shared)
                }
            } catch {
                failures.append(Failure.unreachable.words)
            }
        }
        conclude(failures, isTooOld: isTooOld, isLink: things.allSatisfy(\.isPage))
    }

    private func send(_ shared: Shared) async throws -> Saved {
        let saved: SaveResponse
        switch shared {
        case .page(let url, let html): saved = try await api.savePage(url, html: html)
        case .file(let file, let kind): saved = try await api.upload(file, as: kind)
        case .otherFile: throw Failure.otherShared
        case .nothing:
            throw Failure(
                words: String(localized: "There is nothing in this that Ink & Wit can save."), status: 0)
        }
        return Saved(id: saved.id, shelf: saved.shelf ?? .reading)
    }

    private func keep(_ shared: Shared) -> Bool {
        switch shared {
        case .page(let url, let html): waiting?.keep(url, html: html) == true
        case .file(let file, _): waiting?.keep(file: file) == true
        case .otherFile, .nothing: false
        }
    }

    /// Says what became of all of it: one sentence for one thing, and the numbers for several.
    private func conclude(_ failures: [String], isTooOld: Bool, isLink: Bool) {
        var words = items.isEmpty ? [] : [savedWords(items.map(\.shelf))]
        if isTooOld {
            let device = ThisDevice.name
            let waits =
                count > 1
                ? String(localized: "Ink & Wit needs an update. The rest waits on this \(device) until then.")
                : isLink
                    ? String(
                        localized: "Ink & Wit needs an update. The link waits on this \(device) until then.")
                    : String(
                        localized: "Ink & Wit needs an update. The file waits on this \(device) until then.")
            if !failures.isEmpty { words.append(String(localized: "\(failures.count) could not be saved.")) }
            words.append(waits)
            state = .refused(words.joined(separator: " "))
            return
        }
        if failures.isEmpty, items.isEmpty {
            state = .waiting
            return
        }
        if waits > 0 {
            words.append(
                waits == 1
                    ? String(
                        localized: "1 of them waits on this \(ThisDevice.name) until you next open Ink & Wit."
                    )
                    : String(
                        localized:
                            "\(waits) of them wait on this \(ThisDevice.name) until you next open Ink & Wit.")
            )
        }
        guard let first = failures.first else {
            state = .saved(words.joined(separator: " "))
            return
        }
        if failures.count < count { words.append(String(localized: "\(failures.count) could not be saved.")) }
        state = .refused((words + [first]).joined(separator: " "))
    }

    /// A share that failed through no doing of the member's: without a word of what it was.
    private func note(_ failure: Failure, of shared: Shared) {
        if shared == .nothing {
            Faults.shared.note(.share(.empty))
        } else if failure.isOffline, case .page = shared {
            Faults.shared.note(.share(.lost))
        } else if failure.isRefusal, ![0, 413, 415, 422].contains(failure.status) {
            Faults.shared.note(.share(.refused))
        }
    }

    // MARK: After a save

    /// Whether what was saved can be filed from here.
    var canFile: Bool {
        guard case .saved = state else { return false }
        return !items.isEmpty && !isFiled
    }

    /// The other of the two shelves, when all of it is on one of them: what was archived or read
    /// before is moved from the app, where it is seen.
    var otherShelf: Shelf? {
        if items.allSatisfy({ $0.shelf == .reading }) { return .reference }
        return items.allSatisfy { $0.shelf == .reference } ? .reading : nil
    }

    /// A note is about one thing.
    var canNote: Bool { items.count == 1 }

    /// How long the sheet still stays by itself; nil while it does not close. Who wants to file what
    /// they saved has the time to press, and who does not need do nothing.
    var pause: Duration? {
        guard case .saved = state, !isHeld, !isFiling, trouble == nil else { return nil }
        return .seconds(canFile ? 4 : 1.5)
    }

    func move(to shelf: Shelf) async {
        await file(String(localized: "Moved to \(shelf.place).")) { [api, items] in
            for item in items { try await api.put(item.id, on: shelf) }
        }
    }

    func add(to collection: ListedCollection) async {
        await file(String(localized: "Added to “\(collection.name)”.")) { [api, items] in
            for item in items {
                try await api.run(
                    "POST", ["collections", collection.id, "items"], body: ["itemId": item.id])
            }
        }
    }

    func note(_ words: String) async {
        let words = words.trimmed
        guard !words.isEmpty, let item = items.first else { return }
        await file(String(localized: "Your note was added.")) { [api] in
            try await api.run(
                "POST", ["notes"], body: ["targetType": "item", "targetId": item.id, "body": words])
        }
    }

    func readCollections() async {
        guard collections == nil else { return }
        trouble = nil
        do {
            let list: CollectionList = try await api.send("GET", ["collections"])
            collections = list.collections
        } catch is CancellationError {
        } catch {
            trouble = error.localizedDescription
        }
    }

    private func file(_ done: String, _ work: () async throws -> Void) async {
        guard !isFiling else { return }
        isFiling = true
        trouble = nil
        defer { isFiling = false }
        do {
            try await work()
            isFiled = true
            isHeld = false
            state = .saved(done)
        } catch {
            trouble = error.localizedDescription
        }
    }

    #if DEBUG
        /// What came from the other app, for SafariShareTests: a test has no account to save it in.
        private(set) var handed = ""

        private static func contents(_ shared: Shared) -> String {
            guard case .page(let url, let html) = shared else { return "\(shared)" }
            guard let html else { return "\(url), no page" }
            return "\(url), \(html.count) characters: \(html.prefix(20_000))"
        }

        /// The sheet as the pictures draw it, in the app: `-share saved`, `waiting` or `refused`.
        static let demo: ShareModel? = {
            let state: State
            switch UserDefaults.standard.string(forKey: "share") {
            case "saved": state = .saved(String(localized: "Saved to Reading."))
            case "waiting": state = .waiting
            case "refused": state = .refused(String(localized: "Only PDF and EPUB files can be saved."))
            default: return nil
            }
            return ShareModel(
                token: nil, waiting: nil, state: state, items: [Saved(id: "a1", shelf: .reading)])
        }()
    #endif
}
