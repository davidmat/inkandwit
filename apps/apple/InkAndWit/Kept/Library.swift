import Foundation

/// The member's library as every screen reads it: from the phone. What a member changes is made
/// here at once and sent when it can be; what changed elsewhere is read after (decision 1106).
@Observable
final class Library {
    let api: API
    let kept: Kept
    let files: Files
    /// Finds the kept texts by what they say.
    @ObservationIgnored let texts: Texts
    /// Goes up when the library on the phone changed, so each list reads itself again.
    private(set) var changes = 0
    private(set) var me: Me?
    /// The first reading of the whole library is behind it: an empty shelf is an empty shelf.
    private(set) var isWhole = false
    /// Why the library could not be brought in step the last time, when it could not.
    private(set) var failure: Failure?
    /// Says something to the member: what the API would not take.
    @ObservationIgnored var say: (String) -> Void = { _ in }
    /// On a connection the member wants spared, no text is read ahead.
    @ObservationIgnored var isSparing = false
    /// How long a source that is being read is waited for, before it is looked at again.
    @ObservationIgnored var checkPoll = Duration.seconds(2)

    /// Goes up when the library stops being this member's, so nothing asked for them is kept.
    @ObservationIgnored private(set) var turn = 0
    /// The index of the texts is brought in step, and another text came meanwhile.
    @ObservationIgnored var isFollowing = false
    @ObservationIgnored var isTextAdded = false
    @ObservationIgnored private var running: Task<Void, Never>?
    @ObservationIgnored private var isAskedAgain = false
    @ObservationIgnored private var wantsUpNext = false
    @ObservationIgnored private var isReadingAhead = false
    @ObservationIgnored private var isReadingEntriesAhead = false
    @ObservationIgnored private var isReadingPicturesAhead = false
    @ObservationIgnored private var retry: Task<Void, Never>?
    /// How often it was tried again by itself since it last went well.
    @ObservationIgnored private var retries = 0
    /// Something was not taken and waits, though the API can be reached.
    @ObservationIgnored private var isHeldUp = false
    @ObservationIgnored private var isHomelessSaid = false
    @ObservationIgnored private var isLossSaid = false
    /// How long until it is tried again, longer each time: a fault of a moment is over soon, and a
    /// long one is not asked about all the time.
    @ObservationIgnored var waits: [Duration] = [.seconds(5), .seconds(15), .seconds(60), .seconds(300)]
    /// The pictures of captures that were shown, for when they are shown again.
    @ObservationIgnored private let pictures: NSCache<NSString, NSData> = {
        let cache = NSCache<NSString, NSData>()
        cache.totalCostLimit = 24 * 1024 * 1024
        return cache
    }()
    /// Texts that could not be read ahead: not asked again until the app is opened anew.
    @ObservationIgnored private var unread: Set<String> = []

    init(api: API, kept: Kept, files: Files = .temporary()) {
        self.api = api
        self.kept = kept
        self.files = files
        texts = Texts(
            file: kept.file?.deletingLastPathComponent().appending(path: "texts.sqlite"))
        me = kept.me
        isWhole = kept.isWhole
        files.only { kept.item($0) != nil }
    }

    // MARK: Whose it is

    func belong(to me: Me) throws {
        do {
            if let before = kept.me, before.id != me.id {
                files.clear()
                clearTexts()
            }
            try kept.belong(to: me)
        } catch {
            throw Failure.phoneFull
        }
        self.me = me
        isWhole = kept.isWhole
        changes += 1
    }

    /// Takes the library off the phone. What the member changed and was not sent is deleted too
    /// when they sign out, and waits for them when their session ended by itself.
    func leave(withChanges: Bool) {
        turn += 1
        retry?.cancel()
        retry = nil
        retries = 0
        pictures.removeAllObjects()
        unread = []
        failure = nil
        files.clear()
        do {
            if withChanges { try kept.clear() } else { try kept.clearLibrary() }
        } catch {
            // The phone would not have it deleted one way; the next sign-in tries again.
        }
        me = nil
        isWhole = false
        changes += 1
        clearTexts()
    }

    private func clearTexts() {
        Task { [texts, turn] in await texts.clear(turn: turn) }
    }

    /// What the member did that the API does not know yet.
    var unsent: Int { kept.waiting().count { !$0.edit.isReading } }

    /// Whether anything waits to be sent, the place in a text included.
    var hasWaiting: Bool { kept.next() != nil }

    // MARK: Changing it

    /// Makes a change on the phone, and sends it when it can be.
    func make(_ edit: Edit) throws {
        do {
            do { try kept.add(edit) } catch {
                guard mended(error) else { throw error }
                try kept.add(edit)
            }
        } catch {
            throw Failure.phoneFull
        }
        if edit.isOnLibrary { wantsUpNext = true }
        switch edit {
        // The list behind the reader is told once, when it is left.
        case .opened, .place, .playing, .heard, .draft: break
        default: changes += 1
        }
        Task { await sync() }
    }

    /// An item was read, and the lists show how far.
    func wasRead() { changes += 1 }

    // MARK: In step with the API

    /// Reads everything anew that can have changed, Up next included. The texts that are read ahead
    /// are waited for only when asked: nobody who pulls a list down waits for those.
    func refresh(toTheEnd: Bool = false) async {
        lookAtTheFile()
        wantsUpNext = true
        await sync()
        let ahead = Task {
            await followTexts()
            await readAhead()
            await readEntriesAhead()
            await readPagesAhead()
            await readPicturesAhead()
        }
        if toTheEnd { await ahead.value }
    }

    /// Sends what waits, and reads what changed. Asked for while it is at it, it goes around again.
    func sync() async {
        if let running {
            isAskedAgain = true
            await running.value
            return
        }
        let round = Task {
            repeat {
                isAskedAgain = false
                await once()
            } while isAskedAgain
            // Before anything else runs, so nobody waits for a round that is over.
            running = nil
            tryAgainLater()
        }
        running = round
        await round.value
    }

    /// Whether a round is under way.
    var isSyncing: Bool { running != nil }

    /// After a round that did not go well, goes around again by itself: a change that waits is not
    /// left until the member happens to do something else.
    private func tryAgainLater() {
        retry?.cancel()
        retry = nil
        guard api.token != nil, isHeldUp || failure?.canPass == true else {
            retries = 0
            return
        }
        let wait = waits[min(retries, waits.count - 1)]
        retry = Task { [weak self] in
            guard (try? await Task.sleep(for: wait)) != nil, let self else { return }
            retry = nil
            retries += 1
            await sync()
        }
    }

    /// The phone has little room left: what can be read again is let go.
    func makeRoom() {
        kept.forgetSeen()
        pictures.removeAllObjects()
    }

    private func once() async {
        guard api.token != nil else { return }
        let mine = turn
        isHeldUp = false
        do {
            if kept.me == nil {
                let found = try await api.me()
                guard mine == turn else { return }
                try belong(to: found)
            }
            try await sendWaiting(mine)
            var more = true
            while more, mine == turn {
                let page = try await api.sync(kept.cursor)
                guard mine == turn else { return }
                let written = try await WrittenPage.of(page)
                guard mine == turn else { return }
                try kept.take(written)
                more = page.more
                if page.last { isWhole = true }
                if !page.isEmpty { changes += 1 }
            }
            guard mine == turn else { return }
            failure = nil
            if wantsUpNext {
                let found = try await api.upNext()
                guard mine == turn else { return }
                wantsUpNext = false
                kept.upNext = found.entries
                changes += 1
            }
        } catch let failure as Failure {
            if mine == turn { self.failure = failure }
        } catch let fault as Database.Fault {
            guard mine == turn else { return }
            if mended(fault) {
                // Read again from the start, in the file that is there now.
                isAskedAgain = true
            } else {
                failure = .phoneFull
            }
        } catch {}
    }

    // MARK: Its file

    /// Whether the file was damaged and is made anew, so that it is worth trying again.
    private func mended(_ error: Error) -> Bool {
        guard kept.mend(error) else { return false }
        isWhole = kept.isWhole
        changes += 1
        sayWhatWasLost()
        return true
    }

    /// A library that is in memory, because its file could not be opened, goes back into it as soon
    /// as that can be. Until then the member is told, once.
    private func lookAtTheFile() {
        // Not while a change is on its way: its place in the queue would be another.
        if kept.isHomeless, running == nil, kept.comeBack() {
            me = kept.me
            isWhole = kept.isWhole
            changes += 1
            isHomelessSaid = false
        }
        sayWhatWasLost()
    }

    private func sayWhatWasLost() {
        if kept.isSomethingLost, !isLossSaid {
            isLossSaid = true
            say(
                String(
                    localized:
                        "The library on this \(ThisDevice.name) was damaged and is read again. Something you did without a connection may be lost."
                ))
        } else if kept.isHomeless, !isHomelessSaid {
            isHomelessSaid = true
            say(
                String(
                    localized:
                        "This \(ThisDevice.name) could not open the library it keeps. It may be full. What you do now stays only once it is sent."
                ))
        }
    }

    private func sendWaiting(_ mine: Int) async throws {
        while mine == turn, let next = kept.next(), let me = kept.me {
            kept.sending = next.place
            defer { kept.sending = nil }
            try kept.isTried(next)
            do {
                let answer = try await api.send(next, for: me.id)
                guard mine == turn else { return }
                try kept.settle(next, answer)
                if case .apart(let draft, _) = answer {
                    say(
                        String(
                            localized:
                                "“\(draft.title.prefix(60))” was changed elsewhere. What you wrote here is a draft of its own."
                        ))
                }
            } catch let failure as Failure {
                guard mine == turn else { return }
                switch Outcome(failure, of: next) {
                case .gone: try kept.settle(next, .nothing)
                case .refused where failure.status == 404 && next.edit.collection != nil:
                    try kept.drop(next, goneCollection: next.edit.collection ?? "")
                    say(next.edit.goneWords)
                case .refused:
                    let words = try kept.drop(next)
                    // What fair use refuses and a name that is taken are no fault, and say what they are.
                    let isExplained = failure.status == 403 || failure == .nameTaken
                    if !isExplained { Faults.shared.note(.change(next.edit.name)) }
                    say(isExplained ? "\(words) \(failure.words)" : words)
                case .later:
                    // What changed elsewhere can still be read.
                    isHeldUp = true
                    try kept.failed(next)
                    return
                case .away: throw failure
                }
            }
            changes += 1
        }
    }

    /// What a failure means for a change that waits.
    enum Outcome {
        /// What it was about is not there any more, and reading what changed says so.
        case gone
        case refused, later
        /// Nothing is known of it: no connection, or nobody signed in.
        case away

        init(_ failure: Failure, of waiting: WaitingEdit, now: Double = milliseconds()) {
            switch failure.status {
            // The day's saves are used up, or there is no room for a picture: said now, since
            // waiting would hold up all behind it.
            case 403 where waiting.edit.isHeldToUse: self = .refused
            // So does all that waits for an update of the app.
            case nil, 401, 403, Failure.tooOld.status: self = .away
            case 404 where !waiting.edit.isMissed: self = .gone
            // The item is still being read, or the change is being made right now.
            case .some(let status) where failure.isRefusal && status != 409: self = .refused
            default:
                // Failing for a day, five times and more, it would hold up all that is behind it.
                let since = waiting.firstFailedAt ?? now
                self = waiting.failures >= 4 && now - since > 24 * 3_600_000 ? .refused : .later
            }
        }
    }

    // MARK: Texts

    /// How long the API is waited for when there is something to show instead, in seconds.
    private static let patience = 4.0

    /// An item's text: the kept one when the API has none newer, or when it cannot be reached. On a
    /// poor connection an older one is shown after a few seconds.
    func text(_ item: String) async throws -> Data {
        let held = kept.text(item)
        if let held, held.isCurrent {
            kept.used(item)
            return held.json
        }
        do {
            return try await read(item, patience: held == nil ? nil : Self.patience)
        } catch {
            guard let held, (error as? Failure)?.status != 404 else { throw error }
            kept.used(item)
            return held.json
        }
    }

    private func read(_ item: String, patience: TimeInterval? = nil) async throws -> Data {
        let mine = turn
        // Before it is asked for: one written meanwhile is then found to be newer, and read again.
        let version = kept.version(item)
        let text = try await api.content(item, patience: patience)
        // Not keeping it is no reason not to show it.
        if mine == turn, let version {
            try? kept.keep(text: text, of: item, version: version)
            Task { await followTexts() }
        }
        return text
    }

    /// The summary and the rest of the details, as they are now or as they were last read.
    func enrichment(_ item: String) async -> ItemEnrichment? {
        let mine = turn
        let held = kept.enrichment(item)
        guard
            let found = try? await api.enrichment(
                item, patience: held == nil ? nil : Self.patience)
        else { return held }
        if mine == turn {
            try? kept.keep(found, of: item)
            Task { await followTexts() }
        }
        return found
    }

    /// Reads the newest of Reading before they are opened, so they are there without a connection.
    private func readAhead() async {
        guard !isReadingAhead, !isSparing, failure == nil else { return }
        isReadingAhead = true
        defer { isReadingAhead = false }
        let mine = turn
        for missing in kept.itemsToRead(limit: Kept.textsAhead) {
            let item = missing.item
            guard mine == turn, !isSparing else { return }
            guard item.status == .ready, !unread.contains(item.id) else { continue }
            do {
                // It may have been opened meanwhile, and read for that.
                if missing.text, kept.version(item.id) != kept.heldVersion(item.id) {
                    _ = try await read(item.id)
                }
                if missing.details {
                    let found = try await api.enrichment(item.id)
                    guard mine == turn else { return }
                    try kept.keep(found, of: item.id)
                    Task { await followTexts() }
                }
            } catch let failure as Failure {
                if failure.isOffline || failure.status == 401 { return }
                unread.insert(item.id)
            } catch {
                return
            }
        }
    }
}

// MARK: Files and pictures

extension Library {
    /// Gets the pictures of the texts that were read ahead on Reading, so they are there without a
    /// connection. Those of Feeds are got when an entry is opened: a picture tells its site that
    /// somebody looks, and the member has not (decision 1422).
    private func readPicturesAhead() async {
        guard !isReadingPicturesAhead, isWhole, failure == nil else { return }
        isReadingPicturesAhead = true
        defer { isReadingPicturesAhead = false }
        let pictures = files.pictures
        let (mine, turn, start) = (self.turn, pictures.turn, Date.now)
        pictures.only { kept.item($0) != nil || kept.entry($0) != nil }
        for item in kept.items(.reading, limit: Kept.textsAhead) {
            guard mine == self.turn, !isSparing else { return }
            guard let version = kept.heldVersion(item.id),
                !pictures.isWhole(item.id, version: version), let text = kept.text(item.id)?.json
            else { continue }
            for src in await Pictures.named(in: text) where !pictures.has(src, of: item.id) {
                guard mine == self.turn, !isSparing else { return }
                do {
                    let found: Data? =
                        if src.hasPrefix("/") {
                            try await api.asset(path: src)
                        } else if let address = Pictures.address(src) {
                            try await pictures.ask(address, true)
                        } else { nil }
                    guard let found, Pictures.kind(of: found) != nil else { continue }
                    // The newest are first: when there is no room left, the rest goes without.
                    guard pictures.keep(found, src, of: item.id, turn: turn, since: start) else {
                        return
                    }
                } catch let failure as Failure {
                    if failure.isOffline || failure.status == 401 { return }
                } catch let error as URLError where error.isOfThePhone {
                    return
                } catch {
                    // Its site does not answer, which is no reason to go without the others.
                }
            }
            pictures.isWhole(item.id, version: version, turn: turn)
        }
    }

    /// The PDF of an item with where its text is on its pages: the kept one, or the API's. It goes
    /// with the text that was just read, so ask for that first.
    func pdf(_ item: String) async throws -> (file: Data, layout: Data) {
        let version = kept.heldVersion(item)
        if let version, let found = files.pdf(item, version: version),
            let held = try? Self.held(found.file)
        {
            return (held, found.layout)
        }
        let mine = turn
        async let asked = api.layout(item)
        let file = try await api.file(item)
        // Gone from there once it is kept; one that is not kept leaves the phone when it is closed.
        defer { try? FileManager.default.removeItem(at: file) }
        let held = try Self.held(file)
        let layout = try await asked
        // Not keeping it is no reason not to show it.
        if mine == turn, let version {
            _ = try? files.keep(file, layout: layout, of: item, version: version)
        }
        return (held, layout)
    }

    /// A file as it stands on the disk, read as far as it is needed. It can be read to its end
    /// also when it is deleted meanwhile.
    private static func held(_ file: URL) throws -> Data {
        try Data(contentsOf: file, options: .alwaysMapped)
    }

    /// What a capture shows: the phone's own picture until it was sent, then the API's.
    func picture(of highlight: Highlight) async -> Data? {
        for waiting in kept.waiting(on: highlight.itemId) {
            guard case .capture(highlight.id, _, let capture) = waiting.edit else { continue }
            return capture.image.flatMap { Data(base64Encoded: $0.data) }
        }
        let id = kept.real(highlight.id)
        if let held = pictures.object(forKey: id as NSString) { return Data(referencing: held) }
        let mine = turn
        guard let found = try? await api.asset(path: "/highlights/\(id)/media") else { return nil }
        if mine == turn {
            pictures.setObject(found as NSData, forKey: id as NSString, cost: found.count)
        }
        return found
    }
}

// MARK: The Librarian

extension Library {
    /// Asks the API for something of the Librarian's, and keeps it to be read without a connection.
    func read<Thing: Codable>(_ name: String, _ ask: () async throws -> Thing) async throws -> Thing {
        let mine = turn
        let found = try await ask()
        if mine == turn { try? kept.keep(found, as: name) }
        return found
    }

    /// The name of every page of the Encyclopedia.
    func readPages() async throws -> [PageSummary] {
        try await read("pages") {
            var all: [PageSummary] = []
            var asked: Set<String> = []
            var before: String?
            repeat {
                let found = try await api.pages(before: before)
                all += found.pages
                before = found.next
                // One that comes twice would never end.
            } while before.map({ asked.insert($0).inserted }) ?? false
            return all
        }
    }

    /// Reads those names once a day, so that the iPhone's own search finds a page, and the
    /// Encyclopedia one without a connection.
    private func readPagesAhead() async {
        guard !isSparing, failure == nil, isWhole, kept.age(of: "pages") > 24 * 3_600_000
        else { return }
        _ = try? await readPages()
    }
}

// MARK: Drafts

extension Library {
    @discardableResult
    func readDrafts() async throws -> [Draft] {
        let mine = turn
        let found = try await api.drafts()
        if mine == turn { try? kept.take(found.drafts) }
        return found.drafts
    }

    /// Makes a change to a draft that only the API can: a new one, or where it was published.
    @discardableResult
    func draft(_ ask: () async throws -> Draft) async throws -> Draft {
        let mine = turn
        let draft = try await ask()
        guard mine == turn else { return draft }
        try? kept.take(draft)
        changes += 1
        return draft
    }

    /// Deletes a draft, which only the API can. Words of it that wait are sent first: they would
    /// have no draft to go to afterwards.
    func remove(_ draft: Draft) async throws {
        let mine = turn
        await sync()
        // It was changed elsewhere, which the member is told: what they wanted deleted is another now.
        guard kept.apart[draft.id] == nil else { return }
        guard kept.waitingDraft(draft.id) == nil else { throw failure ?? .unreachable }
        try await api.deleteDraft(draft.id)
        guard mine == turn else { return }
        try? kept.remove(draft: draft.id)
        changes += 1
    }
}

// MARK: Feeds

extension Library {
    /// Subscribes, which only the API can: it reads the source.
    @discardableResult
    func subscribe(_ kind: String, _ settings: [String: String]) async throws -> SyncSource {
        let mine = turn
        let source = try await api.subscribe(kind, settings)
        guard mine == turn else { return source }
        try? kept.add(source)
        changes += 1
        await sync()
        return source
    }

    func unsubscribe(_ source: SyncSource) async throws {
        let mine = turn
        do {
            try await api.unsubscribe(source.id)
        } catch let failure as Failure where failure.status == 404 {
            // It is gone already.
        }
        guard mine == turn else { return }
        try? kept.removeSource(source.id)
        changes += 1
        await sync()
    }

    /// Changes a source's name, folder or what opens first.
    func change(_ source: SyncSource, _ change: [String: String?]) async throws {
        let mine = turn
        let changed = try await api.change(source: source.id, change)
        guard mine == turn else { return }
        try? kept.add(changed)
        changes += 1
        await sync()
    }

    /// Has a source read now, and waits a moment for what it brings.
    func check(_ source: SyncSource) async throws {
        try await api.check(source: source.id)
        for _ in 0..<5 {
            try await Task.sleep(for: checkPoll)
            await sync()
            guard let now = kept.source(source.id) else { return }
            if now.lastCheckedAt != source.lastCheckedAt { return }
        }
    }

    /// Subscribes to what a list from another reader holds, and says what came of each.
    func importSources(_ kind: String, _ list: URL) async throws -> SourceImport {
        let mine = turn
        let report = try await api.importSources(kind, list)
        if mine == turn { await sync() }
        return report
    }

    /// Asks the API for an entry's text and keeps it. The answer says which of the two it is: a
    /// page that cannot be read is answered with the feed's.
    func readEntry(_ id: String, origin: String) async throws -> Data {
        let mine = turn
        let text = try await api.entryContent(id, origin: origin)
        if mine == turn, let said = EntryContent(text) {
            try? kept.keep(text: text, ofEntry: id, said.origin)
        }
        return text
    }

    /// Reads what the feeds sent of the newest unread entries, so they are there without a
    /// connection. Their pages are read only when the member opens them (decision 433).
    private func readEntriesAhead() async {
        guard !isReadingEntriesAhead, !isSparing, failure == nil else { return }
        isReadingEntriesAhead = true
        defer { isReadingEntriesAhead = false }
        let mine = turn
        for entry in kept.entriesToRead(limit: Kept.textsAhead)
        where entry.contentKind != .none {
            guard mine == turn, !isSparing else { return }
            guard !unread.contains(entry.id) else { continue }
            do {
                _ = try await readEntry(entry.id, origin: "feed")
            } catch let failure as Failure {
                if failure.isOffline || failure.status == 401 { return }
                unread.insert(entry.id)
            } catch {
                return
            }
        }
    }
}

extension EntryContent {
    /// What an entry's text says of itself, without the text.
    init?(_ text: Data) {
        guard let said = try? JSONDecoder().decode(EntryContent.self, from: text) else { return nil }
        self = said
    }
}

extension Edit {
    /// What is never dropped without saying so: words of the member's, and what they meant to keep.
    nonisolated var isMissed: Bool {
        switch self {
        case .highlight, .capture, .addNote, .editNote, .saveEntry, .draft, .makeCollection: true
        default: collection != nil
        }
    }

    /// What fair use can refuse.
    nonisolated var isHeldToUse: Bool {
        switch self {
        case .saveEntry, .capture: true
        default: false
        }
    }
}

extension SyncPage {
    var isEmpty: Bool {
        items.isEmpty && highlights.isEmpty && notes.isEmpty && sources.isEmpty
            && entries.isEmpty && collections.isEmpty && collectionItems.isEmpty && gone.isEmpty && !last
    }
}

extension URLError {
    /// There is no connection to ask over, whichever site is asked.
    var isOfThePhone: Bool {
        switch code {
        case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed,
            .internationalRoamingOff, .cancelled:
            true
        default: false
        }
    }
}

extension Failure {
    static let phoneFull = Failure(
        words: String(localized: "This \(ThisDevice.name) could not keep that. It may be full."), status: 0)

    /// It may go well in a while, with nothing changed here.
    var canPass: Bool {
        guard let status else { return true }
        return status >= 500 || status == 408 || status == 429
    }
}
