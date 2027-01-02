import Foundation
import Testing

@testable import InkAndWit

private let saved = #"{"id":"x","type":"article","status":"queued","shelf":"reading"}"#
private let me = #"{"id":"ada","name":"Ada","admin":false}"#

struct ShareTests {
    private let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    private let settings = UserDefaults(suiteName: UUID().uuidString)!

    private func waiting(for member: String? = "ada") -> Waiting {
        let waiting = Waiting(folder: folder, settings: settings)
        waiting.member = member
        return waiting
    }

    private func api(_ door: StandIn) -> API {
        API(base: URL(string: "https://api.example")!, transport: door)
    }

    /// The links a door was asked to save.
    private func saves(_ door: StandIn) -> [URLRequest] {
        door.asked.filter { $0.url?.path() == "/items" }
    }

    private func body(_ request: URLRequest) -> [String: String]? {
        request.httpBody.flatMap { try? JSONDecoder().decode([String: String].self, from: $0) }
    }

    private func file(_ name: String, _ bytes: Int = 4) throws -> URL {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appending(path: name)
        #expect(FileManager.default.createFile(atPath: file.path(percentEncoded: false), contents: Data("%PDF".utf8)))
        let handle = try FileHandle(forWritingTo: file)
        try handle.truncate(atOffset: UInt64(bytes))
        try handle.close()
        return file
    }

    @Test func savesThePageAsSafariShowedIt() async {
        let door = StandIn { _ in (saved, 202) }
        let model = ShareModel(api: api(door), token: "app.secret", isAllowed: true, waiting: nil)
        await model.save(.page(url: "https://example.com/a", html: "<p>here</p>"))
        #expect(model.state == .saved("Saved to Reading."))
        #expect(body(door.asked[0]) == ["url": "https://example.com/a", "html": "<p>here</p>"])
        #expect(door.asked[0].value(forHTTPHeaderField: "Authorization") == "Bearer app.secret")
    }

    /// As the action "Save a link" of the Shortcuts app does.
    @Test func savesALinkByItselfAndNothingThatIsNoPage() async {
        let door = StandIn { _ in (saved, 202) }
        let model = ShareModel(api: api(door), token: "app.secret", isAllowed: true, waiting: nil)
        await model.save(URL(string: "https://example.com/a")!)
        #expect(model.state == .saved("Saved to Reading."))
        #expect(body(door.asked[0]) == ["url": "https://example.com/a"])
        await model.save(URL(string: "mailto:ada@example.com")!)
        #expect(model.state == .refused("There is nothing in this that Ink & Wit can save."))
        #expect(door.asked.count == 1)
    }

    /// What `Info.plist` names is what the app answers to.
    @Test func theIconsMenuLeadsSomewhere() throws {
        let items = try #require(
            Bundle.main.object(forInfoDictionaryKey: "UIApplicationShortcutItems") as? [[String: Any]])
        let ways = items.compactMap { ($0["UIApplicationShortcutItemType"] as? String).flatMap(WayIn.init) }
        #expect(ways == [.add, .search, .ask])
    }

    @Test func nothingIsSentBeforeTheMemberAllowsAI() async {
        let waiting = waiting()
        let model = ShareModel(token: "app.secret", isAllowed: false, waiting: waiting)
        await model.save(.page(url: "https://example.com/a", html: nil))
        #expect(
            model.state
                == .refused("Open Ink & Wit and allow it to use AI first, then try again."))
    }

    @Test func savesByItsAddressAPageTheAPIFindsTooLarge() async {
        var asked = 0
        let door = StandIn { _ in
            asked += 1
            return asked == 1 ? (#"{"error":"too large"}"#, 413) : (saved, 202)
        }
        let model = ShareModel(api: api(door), token: "app.secret", isAllowed: true, waiting: nil)
        await model.save(.page(url: "https://example.com/a", html: "<p>here</p>"))
        #expect(model.state == .saved("Saved to Reading."))
        #expect(body(door.asked[1]) == ["url": "https://example.com/a"])
    }

    @Test func signedOutItAsksNothingAndKeepsNothing() async {
        let door = StandIn { _ in (saved, 202) }
        let model = ShareModel(api: api(door), token: nil, isAllowed: true, waiting: waiting())
        await model.save(.page(url: "https://example.com/a", html: nil))
        #expect(model.state == .refused("Open Ink & Wit and sign in first, then try again."))
        #expect(door.asked.isEmpty)
        #expect(await waiting().save(with: api(door), for: "ada").saved == 0)
    }

    @Test func saysALimitInTheAPIsWordsAndKeepsNothing() async {
        let door = StandIn { _ in (#"{"error":"That is enough for today."}"#, 403) }
        let model = ShareModel(api: api(door), token: "app.secret", isAllowed: true, waiting: waiting())
        await model.save(.page(url: "https://example.com/a", html: nil))
        #expect(model.state == .refused("That is enough for today."))
        #expect(!FileManager.default.fileExists(atPath: folder.path()))
    }

    @Test func aLinkSharedOfflineIsSavedOnceTheAppOpens() async {
        var isOffline = true
        let door = StandIn { request in
            if isOffline { throw URLError(.notConnectedToInternet) }
            return request.url?.path() == "/me" ? (me, 200) : (saved, 202)
        }
        let model = ShareModel(api: api(door), token: "app.secret", isAllowed: true, waiting: waiting())
        await model.save(.page(url: "https://example.com/a", html: "<p>here</p>"))
        #expect(model.state == .waiting)

        let store = SessionStore(service: "test.\(UUID())")
        #expect(store.write("app.secret"))
        defer { store.delete() }
        let app = AppModel(
            api: api(door), store: store, waiting: waiting(), kept: Kept.inMemory(),
            permission: .given())
        await app.saveWaiting()
        #expect(app.notice == nil, "still offline")
        isOffline = false
        await app.saveWaiting()
        #expect(app.notice?.words == "Saved a link you shared offline.")
        #expect(body(saves(door).last!)?["html"] == "<p>here</p>")
        let count = saves(door).count
        await app.saveWaiting()
        #expect(saves(door).count == count, "saved once")
    }

    @Test func whatOneMemberSharedIsNeverSavedForAnother() async {
        #expect(waiting(for: "ada").keep("https://example.com/a", html: nil))
        #expect(!waiting(for: nil).keep("https://example.com/b", html: nil))
        let door = StandIn { _ in (saved, 202) }
        #expect(await waiting().save(with: api(door), for: "bob").saved == 0)
        #expect(door.asked.isEmpty)
        #expect(await waiting().save(with: api(door), for: "ada").saved == 1)
    }

    @Test func signingOutDeletesWhatThatMemberSharedAndNoOneElses() async {
        #expect(waiting(for: "ada").keep("https://example.com/a", html: nil))
        #expect(waiting(for: "bob").keep("https://example.com/b", html: nil))
        let away = StandIn { _ in throw URLError(.notConnectedToInternet) }
        let store = SessionStore(service: "test.\(UUID())")
        #expect(store.write("app.secret"))
        let app = AppModel(
            api: api(away), store: store, waiting: waiting(for: "ada"), kept: Kept.inMemory(),
            permission: .given())
        #expect(await app.stillWaiting() == 1, "said before it is deleted")
        await app.signOut()
        #expect(store.read() == nil)
        let door = StandIn { _ in (saved, 202) }
        #expect(await waiting().save(with: api(door), for: "ada").saved == 0)
        #expect(await waiting().save(with: api(door), for: "bob").saved == 1)
    }

    @Test func whatWaitsOutlivesAnEndedSessionForItsMemberAlone() async {
        #expect(waiting(for: "ada").keep("https://example.com/a", html: nil))
        let ended = StandIn { _ in (#"{"error":"sign in first"}"#, 401) }
        let store = SessionStore(service: "test.\(UUID())")
        defer { store.delete() }
        #expect(store.write("app.old"))
        let app = AppModel(
            api: api(ended), store: store, waiting: waiting(for: "ada"), kept: Kept.inMemory(),
            permission: .given())
        await app.saveWaiting()
        #expect(!app.isSignedIn)
        #expect(waiting().count(for: "ada") == 1)
        waiting().belong(to: "bob")
        #expect(waiting().count(for: "ada") == 0)
    }

    @Test func aPageWaitsByItsAddressOnceManyPagesWait() async throws {
        _ = try file("filler.json", Waiting.roomForPages)
        #expect(waiting().keep("https://example.com/a", html: "<p>here</p>"))
        try FileManager.default.removeItem(at: folder.appending(path: "filler.json"))
        let door = StandIn { _ in (saved, 202) }
        #expect(await waiting().save(with: api(door), for: "ada").saved == 1)
        #expect(body(door.asked[0]) == ["url": "https://example.com/a"])
    }

    @Test func aBotCheckIsSavedByItsAddressAndHoldsUpNoLink() async {
        #expect(waiting().keep("https://example.com/check", html: "<p>Are you human?</p>"))
        try? await Task.sleep(for: .milliseconds(5))
        #expect(waiting().keep("https://example.com/next", html: nil))
        let door = StandIn { request in
            String(decoding: request.httpBody ?? Data(), as: UTF8.self).contains("human")
                ? (#"{"error":"a bot check"}"#, 422) : (saved, 202)
        }
        #expect(await waiting().save(with: api(door), for: "ada").saved == 2)
        #expect(door.asked.count == 3)
        for passing in [401, 403, 408, 429, 500, 503] {
            #expect(!Failure.unanswered(passing).isRefusal, "\(passing)")
        }
    }

    @Test func aRefusedLinkLeavesAndTheNextIsSaved() async {
        #expect(waiting().keep("https://example.com/bad", html: nil))
        try? await Task.sleep(for: .milliseconds(5))
        #expect(waiting().keep("https://example.com/good", html: nil))
        let door = StandIn { request in
            if request.url?.path() == "/me" { return (me, 200) }
            return String(decoding: request.httpBody ?? Data(), as: UTF8.self).contains("bad")
                ? (#"{"error":"invalid request"}"#, 400) : (saved, 202)
        }
        let store = SessionStore(service: "test.\(UUID())")
        #expect(store.write("app.secret"))
        defer { store.delete() }
        let app = AppModel(
            api: api(door), store: store, waiting: waiting(), kept: Kept.inMemory(),
            permission: .given())
        await app.saveWaiting()
        #expect(
            app.notice?.words
                == "Saved a link you shared offline. Could not save https://example.com/bad.")
        #expect(await waiting().save(with: api(door), for: "ada").saved == 0)
    }

    @Test func uploadsAFileUnderItsName() async throws {
        let door = StandIn { _ in (saved, 202) }
        let model = ShareModel(api: api(door), token: "app.secret", isAllowed: true, waiting: nil)
        await model.save(.file(try file("A paper & more.pdf"), .pdf))
        #expect(model.state == .saved("Saved to Reading."))
        #expect(
            door.asked[0].url?.absoluteString
                == "https://api.example/uploads?name=A%20paper%20%26%20more.pdf")
        #expect(door.asked[0].value(forHTTPHeaderField: "Content-Type") == "application/pdf")
    }

    @Test func refusesWhatTheLibraryDoesNotTakeBeforeSendingIt() async throws {
        let door = StandIn { _ in (saved, 202) }
        let model = ShareModel(api: api(door), token: "app.secret", isAllowed: true, waiting: nil)
        await model.save(.file(try file("Large.pdf", API.maxUpload + 1), .pdf))
        #expect(model.state == .refused("This file is too large. A PDF can be up to 80 MB."))
        await model.save(.otherFile)
        #expect(model.state == .refused("Only PDF and EPUB files can be saved."))
        await model.save(.nothing)
        #expect(model.state == .refused("There is nothing in this that Ink & Wit can save."))
        #expect(door.asked.isEmpty)
        #expect(UploadKind(URL(filePath: "/a/Book.EPUB")) == .epub)
        #expect(UploadKind(URL(filePath: "/a/notes.docx")) == nil)
        #expect(UploadKind(URL(filePath: "/a/notes.md")) == .markdown)
        #expect(UploadKind(URL(filePath: "/a/notes.markdown")) == .markdown)
        #expect(UploadKind(URL(filePath: "/a/Notes.TXT")) == .text)
    }

    @Test func theAppAndItsShareSheetReachOnePlace() {
        #expect(Waiting.shared != nil, "the App Group is missing")
    }
}
