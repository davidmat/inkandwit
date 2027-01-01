import Foundation
import Testing

@testable import InkAndWit

/// Recordings that are kept on the phone.
struct RecordingsTests {
    private final class Loads: Downloads {
        var onEvent: (DownloadEvent) -> Void = { _ in }
        var begun: [(request: URLRequest, tag: String)] = []
        var cancelled: [String] = []
        var left: [String] = []

        func begin(_ request: URLRequest, tag: String) { begun.append((request, tag)) }
        func cancel(_ tag: String) { cancelled.append(tag) }
        func running() async -> [String] { left }
    }

    private let folder = URL.temporaryDirectory.appending(path: "recordings-\(UUID().uuidString)")
    private let loads = Loads()
    private let address = URLRequest(url: URL(string: "https://a.example/1.mp3")!)

    private func file(_ size: Int = 10) throws -> URL {
        let file = URL.temporaryDirectory.appending(path: "\(UUID().uuidString).mp3")
        try Data(count: size).write(to: file)
        return file
    }

    private func arrive(_ tag: String, _ size: Int = 10, status: Int = 200, type: String = "audio/mpeg") throws {
        loads.onEvent(.arrived(tag: tag, file: try file(size), status: status, type: type))
    }

    @Test func oneIsKeptAndThereTheNextTime() throws {
        let recordings = Recordings(folder: folder, downloads: loads)
        try recordings.keep("a", from: address)
        #expect(recordings.states["a"] == .coming(nil))
        #expect(recordings.file("a") == nil)
        let tag = try #require(loads.begun.first?.tag)
        loads.onEvent(.came(tag: tag, bytes: 5, all: 10))
        #expect(recordings.states["a"] == .coming(0.5))
        try arrive(tag)
        #expect(recordings.states["a"] == .kept(10))
        #expect(recordings.file("a")?.pathExtension == "mp3")
        let again = Recordings(folder: folder, downloads: Loads())
        #expect(again.states == ["a": .kept(10)] && again.size == 10)
        again.remove("a")
        #expect(again.file("a") == nil)
        #expect(Recordings(folder: folder, downloads: Loads()).states.isEmpty)
    }

    @Test func aStoppedOneDoesNotComeBack() throws {
        let recordings = Recordings(folder: folder, downloads: loads)
        try recordings.keep("a", from: address)
        let tag = loads.begun[0].tag
        recordings.remove("a")
        #expect(loads.cancelled == [tag])
        loads.onEvent(.came(tag: tag, bytes: 5, all: 10))
        try arrive(tag)
        #expect(recordings.states.isEmpty && recordings.file("a") == nil)
        // Asked for again, it is taken, and is not the one that was stopped.
        try recordings.keep("a", from: address)
        #expect(loads.begun[1].tag != tag)
        loads.onEvent(.failed(tag: tag))
        #expect(recordings.states["a"] == .coming(nil))
        try arrive(loads.begun[1].tag)
        #expect(recordings.states["a"] == .kept(10))
    }

    @Test func oneThatArrivesWhileTheAppWasAwayIsTaken() async throws {
        try Recordings(folder: folder, downloads: loads).keep("a", from: address)
        try Recordings(folder: folder, downloads: loads).keep("b", from: address)
        let later = Loads()
        later.left = loads.begun.map(\.tag) + ["somebody/c/1"]
        let recordings = Recordings(folder: folder, downloads: later)
        // Before the phone has said what is under way.
        later.onEvent(.arrived(tag: loads.begun[0].tag, file: try file(), status: 200, type: nil))
        while recordings.states["b"] == nil { await Task.yield() }
        #expect(recordings.states == ["a": .kept(10), "b": .coming(nil)])
        #expect(later.cancelled == ["somebody/c/1"])
    }

    @Test func whatIsNoRecordingOrTooLargeIsSaid() throws {
        let recordings = Recordings(folder: folder, room: 25, downloads: loads)
        var said: [String] = []
        recordings.say = { said.append($0) }
        for (id, status, type) in [("a", 404, "audio/mpeg"), ("b", 200, "text/html")] {
            try recordings.keep(id, from: address)
            try arrive(loads.begun.last!.tag, status: status, type: type)
        }
        try recordings.keep("c", from: address)
        loads.onEvent(.failed(tag: loads.begun.last!.tag))
        #expect(said.count == 3 && recordings.states.isEmpty)
        try recordings.keep("d", from: address)
        loads.onEvent(.came(tag: loads.begun.last!.tag, bytes: 1, all: 26))
        #expect(said.last?.contains("2 GB") == true && recordings.states.isEmpty)
        try recordings.keep("e", from: address)
        try arrive(loads.begun.last!.tag, 25)
        #expect(recordings.size == 25)
        #expect(throws: Failure.self) { try recordings.keep("f", from: address) }
    }

    @Test func signingOutDeletesThemAndLetsGoOfWhatIsUnderWay() async throws {
        let recordings = Recordings(folder: folder, downloads: loads)
        let server = Server()
        server.save("a")
        let library = server.library(
            files: Files(folder: folder.appending(path: "files"), recordings: recordings))
        await library.sync()
        try recordings.keep("a", from: address)
        let first = loads.begun[0].tag
        try arrive(first)
        try recordings.keep("b", from: address)
        let second = loads.begun[1].tag
        let kept = try #require(recordings.file("a"))
        library.leave(withChanges: true)
        #expect(!FileManager.default.fileExists(atPath: kept.path(percentEncoded: false)))
        #expect(loads.cancelled == [second])
        // It arrives for the next member, who did not ask for it.
        try recordings.keep("z", from: address)
        try arrive(second)
        #expect(recordings.states == ["z": .coming(nil)])
    }

    @Test func theRecordingOfAnItemIsAskedWithTheSessionOnlyAtTheAPI() async throws {
        let recordings = Recordings(folder: folder, downloads: loads)
        let server = Server()
        for id in ["a", "b", "c"] {
            server.save(id)
            server.items[id]?.type = .audio
        }
        let library = server.library(
            files: Files(folder: folder.appending(path: "files"), recordings: recordings))
        await library.sync()
        let addresses = [
            "a": "https://api.example/items/a/file", "b": "https://elsewhere.example/b.mp3",
        ]
        server.instead = { asked in
            guard asked.path.hasSuffix("/media") else { return nil }
            let id = asked.path.split(separator: "/")[1]
            let player = addresses[String(id)].map { #"{"kind":"audio","src":"\#($0)","videoId":null}"# }
            return (
                """
                {"itemId":"\(id)","player":\(player ?? "null"),
                "transcript":{"status":"none","source":null,"partial":false,"error":null},
                "visual":{"status":"none","scenes":[],"partial":false,"error":null},"body":[]}
                """, 200
            )
        }
        for id in ["a", "b"] { try await library.keepRecording(try #require(library.kept.item(id))) }
        let header = loads.begun.map { $0.request.value(forHTTPHeaderField: "Authorization") != nil }
        #expect(header == [true, false])
        let third = try #require(library.kept.item("c"))
        await #expect(throws: Failure.self) { try await library.keepRecording(third) }
    }
}
