import AuthenticationServices
import CryptoKit
import Network
import SwiftUI

/// What an action says after it was done, with a way back where there is one (decision 827).
struct Notice: Identifiable {
    /// What it says went well, or did not: the phone is felt to say it too (`NoticeBar`).
    enum Kind { case done, failed, moved }

    let id = UUID()
    var words: String
    var kind = Kind.done
    /// The words on the button: a way back in a text undoes nothing.
    var undoes = String(localized: "Undo")
    /// What was done, as the system names it where it offers to undo it: "Undo Delete".
    var act = ""
    var undo: (() throws -> Void)?
}

/// Who is signed in, and what every screen shares: the library on the phone and the notice.
@Observable
final class AppModel {
    let library: Library
    let notifications: Notifications
    let standing = Standing()
    /// What a keyboard can do on the screens that are shown.
    let keys = Keys()
    private let store: SessionStore
    private let isDemo: Bool
    private let waiting: Waiting?
    private var isSavingWaiting = false
    private var isMeRead = false
    @ObservationIgnored private var network: NWPathMonitor?
    /// Whether there was a connection when the phone last said so.
    @ObservationIgnored private var isConnected = true

    private(set) var isSignedIn = false
    /// Whether the last sign-in ended by itself, which the page for signing in says.
    private(set) var hasEnded = false
    /// Whether the member said yes to the companies whose models read their library. Until then
    /// nothing of it is read or sent.
    private(set) var isAllowed: Bool
    /// The API serves this version of the app no longer (`UpdateScreen.swift`).
    private(set) var isTooOld = false
    private let permission: Permission
    let phoneSearch: PhoneSearch
    /// Opens the pages that turned the library's server away.
    let visits: Visits
    private let glances: Glances?
    /// Goes up with each sign-in, so no screen of one member's library is shown to the next.
    private(set) var member = 0
    var notice: Notice?
    /// The notice that offers a way back in a text.
    @ObservationIgnored private var wayBack: UUID?
    /// The notice whose Undo was used last, wherever it was offered.
    private(set) var undone: Notice.ID?
    /// The app is not on the screen: what it has to say waits until it is.
    @ObservationIgnored private var isAway = false
    @ObservationIgnored private var unsaid: Notice?
    /// How much of the screen the bars at the bottom take, as each screen that is shown finds it
    /// (`reportsBars`).
    var bars: [UUID: CGFloat] = [:]
    /// What is listened to while its page is not open.
    private(set) var listening: Listening?
    var isAdding = false
    /// A sheet says the notices itself, over what it covers.
    var isCovered = false
    var showsAccount = false
    /// The page the account's sheet opens at, in place of its first.
    @ObservationIgnored var accountPlace: MorePlace?
    /// Whether the window has a sidebar, or the account's sheet holds what would be in it.
    @ObservationIgnored var hasSidebar = false
    /// Goes up each time Search is asked for with a key, and its field is then typed in.
    private(set) var searches = 0
    /// Whether the field of Search is typed in, and the tab a key asked for meanwhile.
    var isSearching = false
    var leavesSearchFor: Standing.Tab?

    init(
        api: API = API(), store: SessionStore = SessionStore(), demo: Bool = false,
        demoIsSignedOut: Bool = false,
        waiting: Waiting? = Waiting.shared, kept: Kept = Kept.open(),
        files: Files = Files.open(), phone: Phone = SystemPhone(),
        settings: UserDefaults = .standard, permission: Permission = Permission(),
        index: (any PhoneIndex)? = nil, glances: Glances? = nil
    ) {
        self.glances = glances
        phoneSearch = PhoneSearch(index)
        self.permission = permission
        visits = Visits(settings: settings)
        isAllowed = permission.isGiven
        library = Library(api: api, kept: kept, files: files)
        notifications = Notifications(api: api, phone: phone, store: settings)
        self.waiting = waiting
        self.store = store
        isDemo = demo
        api.token = demo ? (demoIsSignedOut ? nil : "demo") : store.read()
        isSignedIn = api.token != nil
        api.onSessionEnded = { [weak self] in
            guard let self else { return }
            let wasSignedIn = isSignedIn
            forget()
            hasEnded = wasSignedIn
        }
        api.onServed = { [weak self] isServed in
            guard let self, isTooOld == isServed else { return }
            isTooOld = !isServed
            // What waited for the update is sent now.
            if isServed { Task { await self.library.sync() } }
        }
        library.say = { [weak self] words in
            self?.tell(Notice(words: words, kind: .failed))
        }
        library.recordings.say = library.say
        if isSignedIn { standing.bringBack(from: kept) }
    }

    var api: API { library.api }
    var me: Me? { library.me }
    var changes: Int { library.changes }

    /// Reads who is signed in, once for each opening of the app: what is kept says it until then.
    func loadMe() async {
        guard !isMeRead else { return }
        let asked = member
        guard let found = try? await api.me(), asked == member, isSignedIn else { return }
        do { try library.belong(to: found) } catch { return }
        if !isDemo { waiting?.belong(to: found.id) }
        isMeRead = true
        Task { await notifications.renew() }
    }

    /// Brings the phone and the API in step: when the app opens, and when a connection is back. The
    /// connection can come back while the member is asked for their permission: it waits for the yes.
    func refresh(toTheEnd: Bool = false) async {
        await endWhatWasLeft()
        guard isSignedIn, isAllowed else { return }
        await loadMe()
        await saveWaiting()
        // Signing out ends the yes, also while this waited for an answer.
        guard isAllowed else { return }
        await library.refresh(toTheEnd: toTheEnd)
        await glances?.tell(library.kept)
        await Faults.shared.send()
    }

    /// The same while the app is not open, in the moment iOS gives it (`Errand`). Where the phone is
    /// to be spared, only what waits is sent, and nothing is asked for when nothing does.
    func refreshUnseen(isSparing: Bool) async {
        guard isSparing else {
            await refresh(toTheEnd: true)
            // The widgets show its newest card.
            guard isSignedIn, isAllowed, glances != nil else { return }
            await BulletinModel(library: library).load()
            await glances?.tell(library.kept)
            return
        }
        await saveWaiting()
        if isSignedIn, library.hasWaiting { await library.sync() }
    }

    /// The app is not on the screen any more.
    func left() {
        isAway = true
        visits.stop()
    }

    /// Opens what turned the library's server away, while the app is on the screen. Where the phone
    /// is to be spared it waits: a page brings all its pictures along.
    func visit() {
        guard !isDemo, isSignedIn, isAllowed, !isAway, !library.isSparing else { return }
        visits.go(library)
    }

    /// It is again, and says what went on meanwhile.
    func cameBack() {
        isAway = false
        if let unsaid { notice = unsaid }
        unsaid = nil
    }

    private func tell(_ said: Notice) {
        if isAway { unsaid = said } else { notice = said }
    }

    /// Follows the phone's connection for as long as the app runs.
    func followTheNetwork() {
        guard network == nil, !isDemo else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let isThere = path.status == .satisfied
            let isSparing = path.isConstrained
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.library.isSparing = isSparing
                await self.network(isThere: isThere)
            }
        }
        monitor.start(queue: .main)
        network = monitor
    }

    /// The phone says where it stands as soon as it is asked, and each time anything about its
    /// connection changes. The library is read again only when that helps: a connection came back,
    /// or the last reading failed on the one before.
    func network(isThere: Bool) async {
        let was = isConnected
        isConnected = isThere
        if isThere, !was || library.failure?.canPass == true { await refresh() }
    }

    /// The app is left. What was just done is sent before iOS stops it, so that it is there on the
    /// member's other devices, and the iPhone's own search is brought in step.
    func finish() async {
        guard isSignedIn, isAllowed else { return }
        let time = Overtime("Saving what you did")
        defer { time.end() }
        phoneSearch.tell(library.kept)
        await glances?.tell(library.kept)
        // What the screen that is left still has to keep is kept in the same moment.
        await Task.yield()
        if library.isSyncing || library.hasWaiting {
            await library.sync()
            // Signing out may have come meanwhile.
            if isSignedIn {
                phoneSearch.tell(library.kept)
                await glances?.tell(library.kept)
            }
        }
        await phoneSearch.running?.value
    }

    /// Saves what was shared while there was no connection, for the member who shared it.
    func saveWaiting() async {
        guard let waiting, !isDemo, !isSavingWaiting, isSignedIn, isAllowed else { return }
        isSavingWaiting = true
        defer { isSavingWaiting = false }
        await loadMe()
        guard isMeRead, let me else { return }
        let sent = await waiting.save(with: api, for: me.id)
        guard let words = sent.words else { return }
        tell(Notice(words: words, kind: sent.refused.isEmpty ? .done : .failed))
        await library.sync()
    }

    /// Keeps a link that could not be saved now, for when there is a connection. False when the
    /// phone does not take it.
    func keepLink(_ url: String, for shelf: Shelf? = nil) -> Bool {
        !isDemo && waiting?.keep(url, html: nil, shelf: shelf) == true
    }

    /// Keeps a copy of a file in the same way.
    func keepFile(_ file: URL) -> Bool { !isDemo && waiting?.keep(file: file) == true }

    /// Saves a link of a text that is being read.
    func saveLink(_ url: URL) async {
        do {
            let saved = try await api.save(url.absoluteString)
            notice = Notice(words: String(localized: "Saved to \((saved.shelf ?? .reading).place)."))
            await library.sync()
        } catch let failure as Failure where failure.isOffline && keepLink(url.absoluteString) {
            notice = Notice(
                words: String(localized: "Kept on this \(ThisDevice.name). It is saved when you are online."))
        } catch {
            say(error)
        }
    }

    /// Saves the link that was copied, which the control asks for (`SaveCopiedIntent`). iOS gives it to
    /// an app that is on the screen, and asks the member first.
    func saveCopied() async {
        for _ in 0..<30 where UIApplication.shared.applicationState != .active {
            try? await Task.sleep(for: .milliseconds(100))
        }
        guard let link = Self.copied() else {
            notice = Notice(
                words: String(localized: "There is no link to save. Copy one first."), kind: .failed)
            return
        }
        await saveLink(link)
    }

    private static func copied() -> URL? {
        #if DEBUG
            if let asked = UserDefaults.standard.string(forKey: "copied") { return copied(asked) }
        #endif
        let board = UIPasteboard.general
        // Asked first, which needs no permission: who copied a picture is not asked for it.
        guard board.hasURLs || board.hasStrings else { return nil }
        return copied(board.url?.absoluteString ?? board.string ?? "")
    }

    static func copied(_ text: String) -> URL? { links(in: text).first.flatMap(URL.init) }

    // MARK: What is listened to

    /// A recording goes on when its page is left; what played before it is let go.
    func listen(to sound: any Sound, of item: Item) {
        endListening()
        listening = Listening(item: item, sound: sound)
    }

    /// Ends it. `another` begins in its place, so the sound stays with the app.
    func endListening(another: Bool = false) {
        listening?.sound.stop(another: another)
        listening = nil
    }

    /// Gives it back to its page, which is open again.
    func takeBack(_ item: String) -> (any Sound)? {
        guard let listening, listening.item.id == item else { return nil }
        self.listening = nil
        return listening.sound
    }

    /// Something a member asked for did not work: said where notices are, as the app's sentence.
    func say(_ error: Error) {
        guard !(error is CancellationError) else { return }
        notice = Notice(words: error.localizedDescription, kind: .failed)
    }

    /// Opens a place of the sidebar, or of the account's sheet where there is no sidebar.
    func open(_ place: MorePlace, _ tab: Standing.Tab) {
        if hasSidebar { return go(to: tab) }
        accountPlace = place
        showsAccount = true
    }

    /// Whether one of the app's two sheets is open. Escape closes it from the menu: a sheet hears no
    /// keys itself before something in it was pressed.
    var hasSheet: Bool { isAdding || showsAccount }

    func closeSheet() { if isAdding { isAdding = false } else { showsAccount = false } }

    /// Goes to a tab with a key, or from outside over nothing that was open there. A search that is
    /// typed in ends first: an iPad keeps its tabs away while a field is searched, and does not bring
    /// them back when the field's tab is no longer shown.
    func go(to tab: Standing.Tab, _ places: [LibraryPlace]? = nil) {
        if let places { standing[tab] = places }
        if hasSidebar, isSearching, standing.tab == .search, tab != .search {
            leavesSearchFor = tab
        } else {
            standing.tab = tab
        }
    }

    /// The top of Reading, where Up next is.
    func goHome() {
        go(to: .reading, [])
        standing.home += 1
    }

    /// Opens Search with its field ready.
    func search() {
        standing.tab = .search
        searches += 1
    }

    // MARK: The Library's moves, the same wherever an item is listed

    @discardableResult
    func move(_ item: Item, to shelf: Shelf) -> Item? {
        move([item], to: shelf) ? library.kept.item(item.id) : nil
    }

    /// Who is done with a recording does not go on listening to it.
    private func endListeningToWhatIsDone(_ items: [Item]) {
        guard let listening, items.contains(where: { $0.id == listening.item.id }),
            let shelf = library.kept.item(listening.item.id)?.shelf, shelf == .done || shelf == .stacks
        else { return }
        endListening()
    }

    /// Moves one or several items, with one Undo that puts each back where it was.
    @discardableResult
    func move(_ items: [Item], to shelf: Shelf) -> Bool {
        let moved = items.filter { $0.shelf != shelf }
        // Also when only some of them could be moved.
        defer { endListeningToWhatIsDone(moved) }
        return change(
            moved, act: act(items, to: shelf), words: { movedWords($0, to: shelf) },
            { .move(item: $0.id, shelf: shelf) }, back: { .move(item: $0.id, shelf: $0.shelf) })
    }

    @discardableResult
    func delete(_ item: Item) -> Bool { delete([item]) }

    @discardableResult
    func delete(_ items: [Item]) -> Bool {
        if let listening, items.contains(where: { $0.id == listening.item.id }) { endListening() }
        return change(
            items, act: String(localized: "Delete"), words: deletedWords, { .delete(item: $0.id) },
            back: { .restore(item: $0.id) })
    }

    /// Makes the same change to each item. When the phone takes no more, what was changed until
    /// then can still be undone.
    private func change(
        _ items: [Item], act: String, words: ([Item]) -> String, _ edit: (Item) -> Edit,
        back: @escaping (Item) -> Edit
    ) -> Bool {
        var changed: [Item] = []
        var failure: Error?
        for item in items {
            do { try library.make(edit(item)) } catch {
                failure = error
                break
            }
            changed.append(item)
        }
        if let failure, changed.isEmpty {
            say(failure)
            return false
        }
        guard !changed.isEmpty else { return true }
        let said = [words(changed), failure?.localizedDescription].compactMap { $0 }
        notice = Notice(
            words: said.joined(separator: " "), kind: failure == nil ? .done : .failed, act: act
        ) { [library, changed] in
            for item in changed { try library.make(back(item)) }
        }
        return failure == nil
    }

    /// A link inside a text led to another place in it: the way back is offered as an Undo is, by the
    /// button, by a key and by a shake. None is offered where the place has one of its own, as a note has.
    func offerWayBack(_ isThere: Bool, in page: ReaderPage?) {
        if let wayBack, notice?.id == wayBack { notice = nil }
        wayBack = nil
        guard isThere else { return }
        let moved = Notice(
            words: String(localized: "Moved to another place in this text."), kind: .moved,
            undoes: String(localized: "Go back"),
            act: String(localized: "Move"), undo: { [weak page] in page?.goBack() })
        wayBack = moved.id
        notice = moved
    }

    func undo(_ notice: Notice) {
        // Undone by a shake, it may have made room for another by now.
        if self.notice?.id == notice.id { self.notice = nil }
        undone = notice.id
        do { try notice.undo?() } catch { say(error) }
    }

    private func deletedWords(_ items: [Item]) -> String {
        items.count == 1
            ? String(localized: "Deleted “\(items[0].name)”.")
            : String(localized: "Deleted \(items.count) items.")
    }

    private func act(_ items: [Item], to shelf: Shelf) -> String {
        switch shelf {
        case .done: String(localized: "Mark as Read")
        case .stacks: String(localized: "Archive")
        case .reference: String(localized: "Keep as Reference")
        default:
            items.allSatisfy { $0.shelf == .done }
                ? String(localized: "Mark as Unread") : String(localized: "Move to Reading")
        }
    }

    private func movedWords(_ items: [Item], to shelf: Shelf) -> String {
        let count = items.count
        // Each a sentence of its own: a name and a number ask for other words in many languages.
        let name = count == 1 ? items[0].name : nil
        let wasRead = items.allSatisfy { $0.shelf == .done }
        return switch (shelf, name) {
        case (.done, let name?): String(localized: "Marked “\(name)” as read.")
        case (.done, nil): String(localized: "Marked \(count) items as read.")
        case (.stacks, let name?): String(localized: "Archived “\(name)”.")
        case (.stacks, nil): String(localized: "Archived \(count) items.")
        case (.reference, let name?): String(localized: "Kept “\(name)” as reference.")
        case (.reference, nil): String(localized: "Kept \(count) items as reference.")
        case (_, let name?) where wasRead: String(localized: "Marked “\(name)” as unread.")
        case (_, nil) where wasRead: String(localized: "Marked \(count) items as unread.")
        case (_, let name?): String(localized: "Moved “\(name)” to Reading.")
        default: String(localized: "Moved \(count) items to Reading.")
        }
    }

    // MARK: Signing in and out

    /// The member says yes to what `Company.all` lists.
    func allow() {
        permission.give()
        isAllowed = true
    }

    /// Signs in on the web app's own page, in the system's sign-in sheet (decision 1102). Somebody
    /// new begins at the page that makes an account, and comes back the same way (decision 1365).
    func signIn(with browser: WebAuthenticationSession, asNew: Bool = false) async throws {
        let request = SignInRequest()
        let answer: URL
        do {
            answer = try await browser.authenticate(
                using: request.address(api: api.base, asNew: asNew),
                callback: .customScheme(AppEnvironment.scheme),
                additionalHeaderFields: [:])
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            return
        }
        guard let code = request.code(in: answer) else {
            throw Failure(words: String(localized: "Signing in did not finish. Try again."), status: 0)
        }
        let session = try await api.session(code: code, verifier: request.verifier)
        // Before this member turns notifications on: the phone would be the same device.
        await endWhatWasLeft()
        store.left.delete()
        guard store.write(session.token) else {
            throw Failure(
                words: String(localized: "This \(ThisDevice.name) did not keep the sign-in. Try again."),
                status: 0)
        }
        // Whose library this is comes first: what another member kept here is deleted before
        // anything is shown.
        api.token = session.token
        do {
            let me = try await api.me()
            try library.belong(to: me)
            waiting?.belong(to: me.id)
        } catch {
            store.delete()
            api.token = nil
            throw error
        }
        isMeRead = true
        member += 1
        hasEnded = false
        isSignedIn = true
    }

    /// How many things done offline signing out would delete, once sending them was tried. Who takes
    /// their permission back has nothing sent any more: it is counted alone.
    func stillWaiting(sending: Bool = true) async -> Int {
        while isSavingWaiting { try? await Task.sleep(for: .milliseconds(100)) }
        // Who has not said yes, or says no, has nothing sent on the way out.
        if isAllowed, sending {
            await saveWaiting()
            await library.sync()
        }
        guard !isDemo, let waiting, let member = waiting.member else { return library.unsent }
        return library.unsent + waiting.count(for: member)
    }

    /// Ends this app's session, and deletes what still waits: the account sheet asks first. The phone
    /// is signed out even when the API cannot be told, and tells it when there is a connection.
    func signOut() async {
        if !isDemo, let waiting, let leaving = waiting.member { waiting.clear(for: leaving) }
        library.leave(withChanges: true)
        if let token = api.token {
            let device = notifications.device
            if await !end(token, device), !isDemo {
                store.left.write([token, device].compactMap { $0 }.joined(separator: " "))
            }
        }
        forget()
    }

    /// Ends a session, after it took this phone off the member's devices. False when the API did
    /// not answer; any other answer means there is nothing left to end.
    private func end(_ token: String, _ device: String?) async -> Bool {
        let theirs = api.with(token: token)
        do {
            if let device { try await theirs.removePush(device) }
            try await theirs.endSession()
            return true
        } catch let failure as Failure {
            guard let status = failure.status else { return false }
            return status < 500 && status != 429
        } catch {
            return false
        }
    }

    /// Tells the API of who signed out while it could not be reached.
    private func endWhatWasLeft() async {
        guard !isDemo, let kept = store.left.read() else { return }
        let parts = kept.split(separator: " ").map(String.init)
        guard let token = parts.first else { return }
        if await end(token, parts.count > 1 ? parts[1] : nil), store.left.read() == kept {
            store.left.delete()
        }
    }

    /// The session is over. The library leaves the phone with it; what the member changed and was
    /// not sent waits for them to sign in again, unless they signed out.
    private func forget() {
        endListening()
        visits.clear()
        if !isDemo {
            store.delete()
            Browser.forget()
        }
        api.token = nil
        notifications.forget()
        library.leave(withChanges: false)
        phoneSearch.clear()
        glances?.clear()
        isMeRead = false
        if !isDemo { waiting?.member = nil }
        notice = nil
        unsaid = nil
        isAdding = false
        showsAccount = false
        standing.clear()
        Doorbell.shared.clear()
        Errand.cancel()
        isSignedIn = false
        hasEnded = false
        // Asked again after the next sign-in, which can be another member's.
        permission.takeBack()
        isAllowed = false
    }
}

/// The time iOS gives an app that was left to finish what it is at: some seconds.
private final class Overtime {
    private var id = UIBackgroundTaskIdentifier.invalid

    init(_ name: String) {
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            // The time is up, and an app that holds on to it is closed.
            MainActor.assumeIsolated { self?.end() }
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}

/// One round of signing in: a secret that never leaves the app until it has the code, and the
/// word that says the answer is to this question (PKCE, RFC 7636).
struct SignInRequest {
    let verifier = SignInRequest.random()
    let state = SignInRequest.random()

    var challenge: String { Self.base64url(Data(SHA256.hash(data: Data(verifier.utf8)))) }

    func address(api: URL, asNew: Bool = false) -> URL {
        api.appending(path: "app-sign-in").appending(
            queryItems: [
                URLQueryItem(name: "challenge", value: challenge),
                URLQueryItem(name: "state", value: state),
            ] + (asNew ? [URLQueryItem(name: "join", value: "1")] : []))
    }

    func code(in answer: URL) -> String? {
        let items = URLComponents(url: answer, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard items.first(where: { $0.name == "state" })?.value == state else { return nil }
        return items.first { $0.name == "code" }?.value
    }

    private static func random() -> String {
        base64url(SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) })
    }

    static func base64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
