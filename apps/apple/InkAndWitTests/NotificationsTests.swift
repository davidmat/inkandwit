import Foundation
import Testing

@testable import InkAndWit

/// A phone whose member allows it or not.
private final class StandInPhone: Phone {
    var allows = true
    var now = "aa01"
    private(set) var isStopped = false
    private(set) var badge: Int?

    func isAllowed() async -> Bool { allows }
    func ask() async throws -> Bool { allows }
    func token() async throws -> String {
        isStopped = false
        return now
    }
    func stop() {
        isStopped = true
        badge = 0
    }
    func show(badge: Int) { self.badge = badge }
}

@MainActor struct NotificationsTests {
    /// The API's part: its devices, and the setting for all of them.
    private final class Service {
        let server = Server()
        var isSetUp = true
        var isWanted = false
        var devices: [String: (token: String, zone: String)] = [:]

        init() {
            server.instead = { [unowned self] in answer($0) }
        }

        private func answer(_ asked: Server.Asked) -> (String, Int)? {
            switch (asked.method, asked.path) {
            case ("GET", "/push/key"): return (#"{"publicKey":null,"apps":\#(isSetUp)}"#, 200)
            case ("GET", "/push/devices"):
                let all = devices.map { one($0.key) }.joined(separator: ",")
                return (#"{"devices":[\#(all)]}"#, 200)
            case ("POST", "/push/apps"):
                let token = asked.body["token"] as? String ?? ""
                devices["d-\(token)"] = (token, asked.body["timeZone"] as? String ?? "")
                return (one("d-\(token)"), 201)
            case ("DELETE", _) where asked.path.hasPrefix("/push/devices/"):
                devices[String(asked.path.dropFirst("/push/devices/".count))] = nil
                return ("", 204)
            case (_, "/membership"):
                if let settings = asked.body["settings"] as? [String: Any] {
                    isWanted = settings["pushNotifications"] as? Bool ?? isWanted
                }
                return (
                    """
                    {"settings":{"interests":[],"exclusions":[],"boldness":"balanced",\
                    "bulletinFrequency":"daily","recall":true,"pushNotifications":\(isWanted),\
                    "connectors":{},"publicist":{"formats":["x"],"pitchesPerWeek":3,"notes":""}},\
                    "rest":null,"notes":"","connectorSections":[],"updatedAt":null}
                    """, 200
                )
            default: return nil
            }
        }

        private func one(_ id: String) -> String {
            let (token, zone) = devices[id] ?? ("", "")
            return """
                {"id":"\(id)","name":"The app on iPhone","timeZone":"\(zone)",\
                "endpoint":"https://api.push.apple.com/3/device/\(token)","createdAt":1,\
                "lastPushAt":null}
                """
        }
    }

    private let api = Service()
    private let phone = StandInPhone()
    private let store = UserDefaults(suiteName: "test-\(UUID().uuidString)")!

    /// The app, opened (again) on this phone.
    private func open() -> Notifications {
        Notifications(api: api.server.library().api, phone: phone, store: store)
    }

    @Test func turnedOnThePhoneIsOneOfTheMembersDevicesUntilTurnedOff() async {
        let model = open()
        await model.load()
        #expect(model.state == .off)
        model.show(badge: 2)
        #expect(phone.badge == nil, "it was never asked for")
        await model.turnOn()
        #expect(model.state == .on)
        #expect(api.devices.keys.sorted() == ["d-aa01"] && api.isWanted)
        model.show(badge: 2)
        #expect(phone.badge == 2)
        let again = open()
        await again.load()
        #expect(again.state == .on)
        await again.turnOff()
        #expect(again.state == .off && api.devices.isEmpty && phone.isStopped)
        #expect(api.isWanted, "the member's other devices keep theirs")
    }

    @Test func itSaysWhyThereAreNone() async {
        api.isSetUp = false
        let model = open()
        await model.load()
        #expect(model.state == .notSetUp)
        api.isSetUp = true
        phone.allows = false
        await model.turnOn()
        #expect(model.state == .refused)
        #expect(api.devices.isEmpty)
        api.server.isAway = true
        await model.turnOn()
        #expect(model.failure == .unreachable && model.state == .refused)
    }

    @Test func aNewTokenTakesThePlaceOfTheOldOne() async {
        await open().turnOn()
        phone.now = "bb02"
        await open().renew()
        #expect(api.devices.keys.sorted() == ["d-bb02"])
        let sent = api.server.changes.count
        await open().renew()
        #expect(api.server.changes.count == sent, "nothing is new")
    }

    @Test func aPhoneRemovedOnTheWebStaysRemoved() async {
        await open().turnOn()
        api.devices = [:]
        await open().renew()
        #expect(api.devices.isEmpty && phone.isStopped)
        let model = open()
        await model.load()
        #expect(model.state == .off)
    }

    @Test func signingOutEndsThem() async throws {
        let model = open()
        await model.turnOn()
        model.show(badge: 3)
        try await model.leave()
        model.forget()
        #expect(api.devices.isEmpty && phone.isStopped && phone.badge == 0)
        #expect(model.state == nil)
    }

    @Test func signedOutOfflineTheApiIsToldOnceThereIsAConnection() async throws {
        await open().turnOn()
        let session = SessionStore(service: "test.\(UUID())")
        defer {
            session.delete()
            session.left.delete()
        }
        #expect(session.write("app.secret"))
        func app() -> AppModel {
            AppModel(
                api: API(base: URL(string: "https://api.example")!, transport: api.server),
                store: session, waiting: nil, kept: Kept.inMemory(), files: .temporary(),
                phone: phone, settings: store, permission: .given())
        }
        api.server.isAway = true
        await app().signOut()
        #expect(session.read() == nil && phone.isStopped && api.devices.count == 1)
        await app().refresh()
        #expect(session.left.read() != nil, "still no connection")
        api.server.isAway = false
        let answers = api.server.instead
        api.server.instead = { $0.path == "/app/sessions" ? ("", 204) : answers($0) }
        await app().refresh()
        #expect(api.devices.isEmpty && session.left.read() == nil)
        let last = try #require(api.server.asked.last)
        #expect(last.method == "DELETE" && last.path == "/app/sessions")
        #expect(last.headers["Authorization"] == "Bearer app.secret")
        #expect(session.read() == nil, "nobody is signed in")
    }

    @Test func aSessionThatEndedElsewhereLeavesNothingOnThePhone() async {
        let model = open()
        await model.turnOn()
        api.server.isAway = true
        model.forget()
        #expect(phone.isStopped && phone.badge == 0)
        model.show(badge: 1)
        #expect(phone.badge == 0)
    }
}
