import AuthenticationServices
import CryptoKit
import SwiftUI

/// What an action says after it was done, with a way back where there is one (decision 827).
struct Notice: Identifiable {
    let id = UUID()
    var words: String
    var undo: (() async throws -> Void)?
}

/// Who is signed in, and what every screen shares: the API, the notice and the Library's changes.
@Observable
final class AppModel {
    let api: API
    private let store: SessionStore
    private let isDemo: Bool
    private let waiting: Waiting?
    private var isSavingWaiting = false

    private(set) var isSignedIn = false
    /// Goes up with each sign-in, so no screen of one member's library is shown to the next.
    private(set) var member = 0
    private(set) var me: Me?
    /// Goes up when the Library changed, so each list reads itself again.
    private(set) var changes = 0
    var notice: Notice?
    var isAdding = false
    var showsAccount = false

    init(
        api: API = API(), store: SessionStore = SessionStore(), demo: Bool = false,
        waiting: Waiting? = Waiting.shared
    ) {
        self.api = api
        self.waiting = waiting
        self.store = store
        isDemo = demo
        api.token = demo ? "demo" : store.read()
        isSignedIn = api.token != nil
        api.onSessionEnded = { [weak self] in self?.forget() }
    }

    func loadMe() async {
        guard me == nil else { return }
        let asked = member
        guard let found = try? await api.me(), asked == member, isSignedIn else { return }
        me = found
        if !isDemo { waiting?.belong(to: found.id) }
    }

    /// Saves what was shared while there was no connection, for the member who shared it.
    func saveWaiting() async {
        guard let waiting, !isDemo, !isSavingWaiting, isSignedIn else { return }
        isSavingWaiting = true
        defer { isSavingWaiting = false }
        await loadMe()
        guard let me else { return }
        let (saved, refused) = await waiting.save(with: api, for: me.id)
        if saved == 0, refused.isEmpty { return }
        var words: [String] = []
        if saved > 0 {
            words.append("Saved \(saved == 1 ? "a link" : "\(saved) links") you shared offline.")
        }
        // By its address, so the member can still find it.
        if let first = refused.first {
            let others = refused.count == 1 ? "" : " and \(refused.count - 1) more"
            words.append("Could not save \(first.prefix(80))\(others).")
        }
        notice = Notice(words: words.joined(separator: " "))
        libraryChanged()
    }

    func libraryChanged() { changes += 1 }

    /// Something a member asked for did not work: said where notices are, as the app's sentence.
    func say(_ error: Error) {
        guard !(error is CancellationError) else { return }
        notice = Notice(words: error.localizedDescription)
    }

    // MARK: The Library's moves, the same wherever an item is listed

    @discardableResult
    func move(_ item: Item, to shelf: Shelf) async -> Item? {
        do {
            let moved = try await api.move(item.id, to: shelf)
            let from = item.shelf
            notice = Notice(words: movedWords(item, to: shelf)) { [api] in
                _ = try await api.move(item.id, to: from)
            }
            libraryChanged()
            return moved
        } catch {
            say(error)
            return nil
        }
    }

    @discardableResult
    func delete(_ item: Item) async -> Bool {
        do {
            try await api.delete(item.id)
            notice = Notice(words: "Deleted “\(item.name)”.") { [api] in
                try await api.restore(item.id)
            }
            libraryChanged()
            return true
        } catch {
            say(error)
            return false
        }
    }

    func undo(_ notice: Notice) async {
        self.notice = nil
        do {
            try await notice.undo?()
            libraryChanged()
        } catch {
            say(error)
        }
    }

    private func movedWords(_ item: Item, to shelf: Shelf) -> String {
        switch shelf {
        case .done: "Marked “\(item.name)” Done."
        case .stacks: "Archived “\(item.name)” to the Stacks."
        case .reference: "Kept “\(item.name)” as reference."
        default: "Moved “\(item.name)” to Reading."
        }
    }

    // MARK: Signing in and out

    /// Signs in on the web app's own page, in the system's sign-in sheet (decision 1102).
    func signIn(with browser: WebAuthenticationSession) async throws {
        let request = SignInRequest()
        let answer: URL
        do {
            answer = try await browser.authenticate(
                using: request.address(api: api.base),
                callback: .customScheme(AppEnvironment.scheme),
                additionalHeaderFields: [:])
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            return
        }
        guard let code = request.code(in: answer) else {
            throw Failure(words: "Signing in did not finish. Try again.", status: 0)
        }
        let session = try await api.session(code: code, verifier: request.verifier)
        guard store.write(session.token) else {
            throw Failure(words: "This iPhone did not keep the sign-in. Try again.", status: 0)
        }
        api.token = session.token
        member += 1
        isSignedIn = true
    }

    /// How many links shared offline signing out would delete, once saving them was tried.
    func stillWaiting() async -> Int {
        while isSavingWaiting { try? await Task.sleep(for: .milliseconds(100)) }
        await saveWaiting()
        guard !isDemo, let waiting, let member = waiting.member else { return 0 }
        return waiting.count(for: member)
    }

    /// Ends this app's session, and deletes what still waits: the account sheet asks first. The phone
    /// forgets the session even when the API cannot be told: it then runs out by itself, and
    /// Membership can end it.
    func signOut() async {
        if !isDemo, let waiting, let leaving = waiting.member { waiting.clear(for: leaving) }
        try? await api.endSession()
        forget()
    }

    private func forget() {
        if !isDemo { store.delete() }
        api.token = nil
        me = nil
        if !isDemo { waiting?.member = nil }
        notice = nil
        isAdding = false
        showsAccount = false
        isSignedIn = false
    }
}

/// One round of signing in: a secret that never leaves the app until it has the code, and the
/// word that says the answer is to this question (PKCE, RFC 7636).
struct SignInRequest {
    let verifier = SignInRequest.random()
    let state = SignInRequest.random()

    var challenge: String { Self.base64url(Data(SHA256.hash(data: Data(verifier.utf8)))) }

    func address(api: URL) -> URL {
        api.appending(path: "app-sign-in").appending(queryItems: [
            URLQueryItem(name: "challenge", value: challenge),
            URLQueryItem(name: "state", value: state),
        ])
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
