import Foundation
import Observation

/// A source a link is, or names, as the API found it.
nonisolated struct LinkSource: Codable, Hashable, Sendable {
    var kind: String
    var label: String
    var title: String?
    /// What subscribes to it, as it is.
    var settings: [String: String]
    /// The link is the source itself, and not a page that names one.
    var isItself: Bool

    // The contract calls it `self`, which Swift has a meaning of its own for, so the generated
    // models leave it out.
    private enum CodingKeys: String, CodingKey {
        case kind, label, title, settings
        case isItself = "self"
    }
}

nonisolated struct LinkCheck: Codable, Hashable, Sendable {
    var url: String
    var source: LinkSource?
}

nonisolated struct LinkChecks: Codable, Hashable, Sendable {
    var links: [LinkCheck]
}

extension API {
    /// The most links one question takes (`MAX_LINK_CHECKS` in packages/schema).
    static let maxLinkChecks = 20

    /// What each link is to Feeds, before anything is saved.
    func check(links: [String]) async throws -> [LinkCheck] {
        let answer: LinkChecks = try await send("POST", ["links", "check"], body: ["urls": links])
        return answer.links
    }
}

/// What Add will do with what was pasted: each link is asked about once typing stops, gets what the
/// web app would offer first (decision 851), and can be changed before anything is saved.
@Observable
final class AddModel {
    enum Choice: Hashable { case reading, reference, subscribe }

    var text = "" {
        didSet {
            guard text != oldValue else { return }
            links = InkAndWit.links(in: text)
            error = nil
            said = nil
        }
    }
    private(set) var links: [String] = []
    private(set) var error: String?
    /// What was saved while something else still waits for the member here.
    private(set) var said: String?
    private(set) var isSaving = false
    /// What is on its way, in words: a large file takes a while, and so does a long list.
    private(set) var doing: String?

    /// What the API found; a link it has not answered for is missing.
    private var found: [String: LinkCheck] = [:]
    /// Links that could not be asked about (offline, refused): shown as pages, asked again on Save.
    private var guessed = Set<String>()
    private var picked: [String: Choice] = [:]

    // MARK: What each link becomes

    func source(of link: String) -> LinkSource? { found[link]?.source }
    func isChecked(_ link: String) -> Bool { found[link] != nil }

    func choices(for link: String) -> [Choice] {
        source(of: link) == nil ? [.reading, .reference] : [.subscribe, .reading, .reference]
    }

    /// The member's pick, else what is offered: a feed's own address and the front page of a site
    /// that names a feed are subscribed to, anything else goes where the API would file it.
    func choice(for link: String) -> Choice {
        if let pick = picked[link], choices(for: link).contains(pick) { return pick }
        if let source = source(of: link), source.isItself || Self.isFrontPage(link) { return .subscribe }
        return filed(link: link) == .reference ? .reference : .reading
    }

    func pick(_ choice: Choice, for link: String) { picked[link] = choice }

    private static func isFrontPage(_ link: String) -> Bool {
        guard let parts = URLComponents(string: link) else { return false }
        return ["", "/"].contains(parts.path) && parts.query == nil
    }

    // MARK: Asking

    /// Asks about the links nobody asked about yet, a moment after typing stopped.
    func check(with api: API, after wait: Duration = .milliseconds(400)) async {
        let asked = links.filter { found[$0] == nil }
        guard !asked.isEmpty, (try? await Task.sleep(for: wait)) != nil else { return }
        await ask(asked, api)
    }

    private func ask(_ links: [String], _ api: API) async {
        for start in stride(from: 0, to: links.count, by: API.maxLinkChecks) {
            let some = Array(links[start..<min(start + API.maxLinkChecks, links.count)])
            do {
                for check in try await api.check(links: some) {
                    found[check.url] = check
                    guessed.remove(check.url)
                }
            } catch {
                // The text was changed, and who asks next asks about these too.
                if Task.isCancelled { return }
                for link in some {
                    found[link] = LinkCheck(url: link, source: nil)
                    guessed.insert(link)
                }
            }
        }
    }

    // MARK: Saving

    /// What came of it, for the words that say so.
    private struct Outcome {
        /// The shelf each thing is on now.
        var saved: [Shelf] = []
        var waiting = 0
        var waitingFiles = 0
        var subscribed: [String] = []
        var failed: [(what: String, name: String, words: String)] = []

        /// One sentence for each kind of thing that happened.
        var words: String {
            var words: [String] = []
            if !saved.isEmpty { words.append(savedWords(saved)) }
            if !subscribed.isEmpty {
                let names = subscribed.map { "“\($0)”" }.joined(separator: ", ")
                words.append(String(localized: "Subscribed to \(names)."))
            }
            if waiting + waitingFiles == 1 {
                words.append(
                    String(localized: "Kept on this \(ThisDevice.name). It is saved when you are online."))
            } else if waiting + waitingFiles > 1 {
                let device = ThisDevice.name
                words.append(
                    waitingFiles == 0
                        ? String(
                            localized:
                                "\(waiting) links are kept on this \(device). They are saved when you are online."
                        )
                        : waiting == 0
                            ? String(
                                localized:
                                    "\(waitingFiles) files are kept on this \(device). They are saved when you are online."
                            )
                            : String(
                                localized:
                                    "\(waiting + waitingFiles) things are kept on this \(device). They are saved when you are online."
                            ))
            }
            return words.joined(separator: " ")
        }

        /// What is left, with the API's reason.
        var trouble: String? {
            guard let first = failed.first else { return nil }
            if failed.count == 1, saved.isEmpty, subscribed.isEmpty, waiting + waitingFiles == 0 {
                return first.words
            }
            let reasons = failed.prefix(3).map { "\($0.name): \($0.words)" }
            let more = failed.count > 3 ? [String(localized: "And \(failed.count - 3) more.")] : []
            return ([words, String(localized: "\(failed.count) could not be saved.")] + reasons + more).filter
            { !$0.isEmpty }
            .joined(separator: " ")
        }
    }

    /// Saves every link as it stands, and says what came of it once nothing is left to do. What was
    /// not saved stays in the field, with the reason.
    func save(with library: Library, keep: (String, Shelf?) -> Bool) async -> String? {
        guard !isSaving else { return nil }
        guard !links.isEmpty else {
            if !text.trimmed.isEmpty { error = String(localized: "That is not a web address.") }
            return nil
        }
        let links = links
        return await work { outcome in
            // Save goes ahead on no guess: a feed that is saved at once is still subscribed to.
            await ask(
                links.filter { picked[$0] == nil && (found[$0] == nil || guessed.contains($0)) }, library.api)
            for (at, link) in links.enumerated() {
                if links.count > 1 { doing = String(localized: "Saving \(at + 1) of \(links.count)…") }
                do {
                    if choice(for: link) == .subscribe, let source = source(of: link) {
                        let made = try await library.subscribe(source.kind, source.settings)
                        outcome.subscribed.append(made.title ?? made.feedTitle ?? source.title ?? made.name)
                    } else {
                        let saved = try await library.api.savePage(link, to: shelf(pickedFor: link))
                        outcome.saved.append(saved.shelf ?? .reading)
                    }
                } catch let failure as Failure
                    where failure.isOffline && choice(for: link) != .subscribe
                    && keep(link, shelf(pickedFor: link))
                {
                    outcome.waiting += 1
                } catch {
                    outcome.failed.append((link, addressInWords(link), error.localizedDescription))
                }
            }
            if !outcome.failed.isEmpty { text = outcome.failed.map(\.what).joined(separator: " ") }
        }
    }

    /// Sends files, and says what came of it when nothing is left to do.
    func send(_ files: [URL], with library: Library, keep: (URL) -> Bool) async -> String? {
        guard !isSaving, !files.isEmpty else { return nil }
        let words = await work { outcome in
            for (at, file) in files.enumerated() {
                let name = file.lastPathComponent
                doing =
                    files.count > 1
                    ? String(localized: "Sending “\(name)” (\(at + 1) of \(files.count))…")
                    : String(localized: "Sending “\(name)”…")
                // A file of another app's is lent for as long as it is asked for.
                let isLent = file.startAccessingSecurityScopedResource()
                defer { if isLent { file.stopAccessingSecurityScopedResource() } }
                do {
                    guard let kind = UploadKind(file) else { throw Failure.otherFile }
                    outcome.saved.append(try await library.api.upload(file, as: kind).shelf ?? .reading)
                } catch let failure as Failure where failure.isOffline && keep(file) {
                    outcome.waitingFiles += 1
                } catch {
                    outcome.failed.append((name, "“\(name)”", error.localizedDescription))
                }
            }
        }
        // Links that were pasted and not saved yet keep the sheet open.
        guard !links.isEmpty else { return words }
        said = words
        return nil
    }

    func refuse(_ words: String) { error = words }

    private func work(_ work: (inout Outcome) async -> Void) async -> String? {
        isSaving = true
        error = nil
        said = nil
        defer {
            isSaving = false
            doing = nil
        }
        var outcome = Outcome()
        await work(&outcome)
        error = outcome.trouble
        return outcome.failed.isEmpty ? outcome.words : nil
    }

    private func shelf(pickedFor link: String) -> Shelf? {
        switch picked[link] {
        case .reading: .reading
        case .reference: .reference
        default: nil
        }
    }
}
