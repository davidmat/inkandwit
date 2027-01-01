import Foundation
import Observation

/// What another app shared.
nonisolated enum Shared: Equatable, Sendable {
    /// A link, with the page when it was shared from Safari.
    case page(url: String, html: String?)
    case file(URL, UploadKind)
    case otherFile
    case nothing
}

/// One share: saves what was shared and says what became of it.
@Observable
final class ShareModel {
    enum State: Equatable {
        case saving
        case saved(String)
        case waiting
        case refused(String)
    }

    private(set) var state = State.saving
    private let api: API
    private let waiting: Waiting?
    private let isAllowed: Bool

    init(
        api: API = API(), token: String? = SessionStore().read(),
        isAllowed: Bool = Permission().isGiven, waiting: Waiting? = Waiting.shared,
        state: State = .saving
    ) {
        self.api = api
        self.waiting = waiting
        self.isAllowed = isAllowed
        self.state = state
        api.token = token
    }

    /// A link by itself. Any other address is no page to save.
    func save(_ link: URL) async {
        let isPage = ["http", "https"].contains(link.scheme?.lowercased())
        await save(isPage ? .page(url: link.absoluteString, html: nil) : .nothing)
    }

    func save(_ shared: Shared) async {
        guard api.token != nil else {
            state = .refused("Open Ink & Wit and sign in first, then try again.")
            return
        }
        guard isAllowed else {
            state = .refused("Open Ink & Wit and allow it to use AI first, then try again.")
            return
        }
        do {
            let saved: SaveResponse
            switch shared {
            case .page(let url, let html): saved = try await api.savePage(url, html: html)
            case .file(let file, let kind): saved = try await api.upload(file, as: kind)
            case .otherFile: throw Failure.otherFile
            case .nothing: throw Failure(words: "There is nothing in this that Ink & Wit can save.", status: 0)
            }
            state = .saved("Saved to \((saved.shelf ?? .reading).place).")
        } catch let failure as Failure {
            if case .page(let url, let html) = shared, failure.isOffline,
                waiting?.keep(url, html: html) == true
            {
                state = .waiting
            } else if failure.isTooOld {
                // A link waits for the update as it does for a connection.
                if case .page(let url, let html) = shared, waiting?.keep(url, html: html) == true {
                    state = .refused(
                        "Ink & Wit needs an update. The link waits on this iPhone until then.")
                } else {
                    state = .refused("Update Ink & Wit in the App Store, then try again.")
                }
            } else if failure.status == 401 {
                state = .refused("Your sign-in ended. Open Ink & Wit and sign in, then try again.")
            } else {
                state = .refused(failure.words)
                note(failure, of: shared)
            }
        } catch {
            state = .refused(Failure.unreachable.words)
        }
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

    #if DEBUG
        /// The sheet as the pictures draw it, in the app: `-share saved`, `waiting` or `refused`.
        static let demo: ShareModel? = {
            let state: State
            switch UserDefaults.standard.string(forKey: "share") {
            case "saved": state = .saved("Saved to Reading.")
            case "waiting": state = .waiting
            case "refused": state = .refused("Only PDF and EPUB files can be saved.")
            default: return nil
            }
            return ShareModel(token: nil, waiting: nil, state: state)
        }()
    #endif
}
