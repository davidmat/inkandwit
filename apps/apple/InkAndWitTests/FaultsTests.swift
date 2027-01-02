import Foundation
import Testing

@testable import InkAndWit

/// What the app tells of its own failures (decision 1390), and what it does when the API serves it no
/// longer (decision 1391).
struct FaultsTests {
    private let store = UserDefaults(suiteName: "faults.\(UUID())")!
    private let app = AppVersion(version: "1.2", build: "34")
    private let tooOld = (#"{"error":"Update the app."}"#, 426)

    private func settles(_ isSo: () -> Bool) async throws {
        for _ in 0..<200 where !isSo() { try await Task.sleep(for: .milliseconds(10)) }
        #expect(isSo())
    }

    // MARK: What a fault says

    @Test func namesAnAnswerByItsRouteAlone() {
        let diary = ["items", "my diary", "content"]
        #expect(Fault(.answer("GET", diary)).place == "GET /items/{id}/content")
        #expect(Fault(.answer("POST", ["entries", "read"])).place == "POST /entries/read")
        #expect(Fault(.answer("GET", ["my", "diary"])).place == "other")
    }

    /// Every fault there can be, made with words where a request has an id: none of them is in it.
    @Test func holdsNothingButNamesOfTheProgram() throws {
        let whats: [Fault.What] =
            [.answer("GET", ["items", "my diary"]), .answer("my diary", ["my diary"])]
            + Fault.Text.allCases.map { .text($0) } + Fault.Library.allCases.map { .library($0) }
            + Fault.Change.allCases.map { .change($0) } + Fault.Share.allCases.map { .share($0) }
            + [.crash(nil), .hang(.init(file: .share, offset: 0x1a2b))]
        let odd = AppVersion(version: "my diary", build: "my diary")
        for fault in whats.map({ Fault($0, in: odd) }) {
            let said = String(decoding: try JSONEncoder().encode(fault), as: UTF8.self)
            #expect(!said.contains("diary"))
            #expect(fault.place.wholeMatch(of: /([A-Z]{3,6} )?[A-Za-z\/{}.-]{1,80}/) != nil)
            #expect(fault.frame.wholeMatch(of: /(InkAndWit(Share)?\+0x[0-9a-f]{1,8})?/) != nil)
            #expect(fault.version == "0" && fault.build == "0")
        }
        #expect(Fault(.hang(.init(file: .share, offset: 0x1a2b))).frame == "InkAndWitShare+0x1a2b")
    }

    @Test func findsTheAppsOwnCodeInAStack() {
        func stack(_ perThread: Bool) -> Data {
            Data(
                """
                {"callStackPerThread":\(perThread),"callStacks":[
                 {"threadAttributed":false,"callStackRootFrames":[
                  {"binaryName":"InkAndWit","offsetIntoBinaryTextSegment":1}]},
                 {"threadAttributed":true,"callStackRootFrames":[
                  {"binaryName":"libsystem_kernel.dylib","offsetIntoBinaryTextSegment":9,"subFrames":[
                   {"binaryName":"InkAndWit","offsetIntoBinaryTextSegment":4329963520,
                    "address":4333717704,"subFrames":[
                     {"binaryName":"InkAndWit","offsetIntoBinaryTextSegment":255}]}]}]}]}
                """.utf8)
        }
        #expect(CallStack.spot(stack(true)) == .init(file: .app, offset: 3_754_184))
        #expect(CallStack.spot(stack(false)) == .init(file: .app, offset: 255))
        #expect(CallStack.spot(Data("{}".utf8)) == nil)
    }

    // MARK: How it is sent

    @Test func keepsAFaultUntilThereIsAConnection() async throws {
        let server = Server()
        server.instead = { $0.path == "/app-faults" ? ("", 204) : nil }
        let api = server.library().api
        let first = Faults()
        first.start(store)
        first.carry { try await api.report($0) }
        server.isAway = true
        first.note(.library(.memory), in: app)
        first.note(.library(.memory), in: app)
        await first.send()
        #expect(first.waiting.count == 1)

        // The app was closed meanwhile.
        let next = Faults()
        next.start(store)
        next.carry { try await api.report($0) }
        server.isAway = false
        await next.send()
        #expect(next.waiting.isEmpty)
        let sent = server.asked.last?.body["faults"] as? [[String: String]]
        #expect(
            sent == [
                ["kind": "library", "place": "memory", "frame": "", "version": "1.2", "build": "34"]
            ])
    }

    @Test func sendsNoMoreThanTheDayAllows() async throws {
        let faults = Faults()
        faults.start(store)
        var sent = 0
        let now = Date.now
        func fill(_ from: UInt32) {
            for offset in from..<(from + 30) {
                faults.note(.crash(.init(file: .app, offset: offset)), in: app)
            }
        }
        fill(0)
        #expect(faults.waiting.count == Faults.most)
        faults.carry { sent += $0.count }
        await faults.send(now: now)
        #expect(sent == Fault.aDay)
        fill(100)
        await faults.send(now: now)
        #expect(sent == Fault.aDay)
        #expect(!faults.waiting.isEmpty)
        await faults.send(now: now.addingTimeInterval(86_400))
        #expect(sent == 2 * Fault.aDay)
    }

    @Test func doesNothingBeforeItIsStarted() {
        let faults = Faults()
        faults.note(.library(.anew))
        #expect(faults.waiting.isEmpty)
    }

    // MARK: A version that is too old

    @Test func eachRequestSaysTheVersion() async throws {
        let server = Server()
        let library = server.library()
        await library.sync()
        #expect(!server.asked.isEmpty)
        #expect(server.asked.allSatisfy { $0.headers["Ink-App"] == AppVersion.this.named })
        #expect(app.named == "ios 1.2 (34)")
    }

    @Test func whatWasDoneWaitsForTheUpdateAndIsSentAfterIt() async throws {
        let server = Server()
        server.save("a")
        let library = server.library()
        await library.sync()
        var served: [Bool] = []
        library.api.onServed = { served.append($0) }
        server.instead = { _ in tooOld }
        try library.make(
            .highlight(
                id: "phone-1", item: "a",
                selection: Selection(
                    quote: "q", prefix: "", suffix: "", position: Position(start: 0, end: 1))))
        try library.make(.move(item: "a", shelf: .done))
        await library.sync()
        #expect(library.unsent == 2)
        #expect(library.failure == .tooOld)
        #expect(served.allSatisfy { !$0 } && !served.isEmpty)
        #expect(library.kept.item("a")?.shelf == .done, "the library can still be read")
        #expect(library.api.token != nil)

        server.instead = { _ in nil }
        await library.sync()
        #expect(library.unsent == 0)
        #expect(served.last == true)
        #expect(server.items["a"]?.shelf == .done)
    }

    @Test func aSharedLinkWaitsForTheUpdate() async {
        let waiting = Waiting(
            folder: URL.temporaryDirectory.appending(path: UUID().uuidString), settings: store)
        waiting.member = "ada"
        let server = Server()
        server.instead = { _ in tooOld }
        let model = ShareModel(
            api: server.library().api, token: "app.secret", isAllowed: true, waiting: waiting)
        await model.save(.page(url: "https://example.com/a", html: nil))
        #expect(
            model.state
                == .refused("Ink & Wit needs an update. The link waits on this \(ThisDevice.name) until then."))
        #expect(waiting.count(for: "ada") == 1)
        let sent = await waiting.save(with: server.library().api, for: "ada")
        #expect(sent.saved == 0 && sent.refused.isEmpty)
        #expect(waiting.count(for: "ada") == 1, "the app did not drop it")
    }
}
