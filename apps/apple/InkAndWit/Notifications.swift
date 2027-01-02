import SwiftUI
import UserNotifications

/// What the phone does for notifications. The tests and the demo library have one of their own.
protocol Phone: AnyObject {
    /// Whether the member lets the app notify them.
    func isAllowed() async -> Bool
    /// Asks them, the first time; after that it says what they chose.
    func ask() async throws -> Bool
    /// What Apple's service knows the app on this phone by.
    func token() async throws -> String
    /// Takes no more of them, and takes away what is there.
    func stop()
    func show(badge: Int)
}

/// Notifications on this phone: at most one a day, when the Bulletin has something new (decisions
/// 528 and 1116). The phone is one of the member's devices, which the API keeps and the web app
/// lists; the switch for all of them is Membership's.
@Observable
final class Notifications {
    enum State { case notSetUp, refused, off, on }

    /// Nil until it was read.
    private(set) var state: State?
    private(set) var failure: Failure?
    private(set) var isChanging = false

    private let api: API
    private let phone: Phone
    private let store: UserDefaults
    /// Goes up when the member leaves: what was asked for them says nothing about the next one.
    private var turn = 0

    init(api: API, phone: Phone, store: UserDefaults = .standard) {
        self.api = api
        self.phone = phone
        self.store = store
    }

    /// The API's id of this phone, while it has one.
    private(set) var device: String? {
        get { store.string(forKey: "push-device") }
        set { store.set(newValue, forKey: "push-device") }
    }

    /// Reads how it stands: it can be turned off on the web and in the phone's settings too.
    func load() async {
        let mine = turn
        do {
            let found = try await read()
            guard mine == turn else { return }
            state = found
            failure = nil
        } catch let failure as Failure {
            if mine == turn { self.failure = failure }
        } catch {}
    }

    private func read() async throws -> State {
        guard try await api.pushKey().apps else { return .notSetUp }
        guard device != nil else { return .off }
        let isThere = try await api.pushDevices().devices.contains { $0.id == device }
        guard isThere else {
            device = nil
            return .off
        }
        guard await phone.isAllowed() else { return .refused }
        return try await api.membership().settings.pushNotifications ? .on : .off
    }

    /// Asks the member, tells the API of this phone and turns the setting on.
    func turnOn() async {
        await change { [self] in
            guard try await api.pushKey().apps else { return .notSetUp }
            guard try await phone.ask() else { return .refused }
            try await register(phone.token())
            _ = try await api.change(MembershipChange(settings: .init(pushNotifications: true)))
            return .on
        }
    }

    /// For this phone alone: the member's other devices keep theirs.
    func turnOff() async {
        await change { [self] in
            try await leave()
            return .off
        }
    }

    /// Sends one to this phone now.
    func test() async -> Bool {
        guard let device else { return false }
        return (try? await api.testPush(to: device).delivered) == true
    }

    private func change(_ how: () async throws -> State) async {
        guard !isChanging else { return }
        isChanging = true
        failure = nil
        defer { isChanging = false }
        let mine = turn
        do {
            let found = try await how()
            if mine == turn { state = found }
        } catch let failure as Failure {
            self.failure = failure
        } catch {
            failure = Failure(
                words: String(localized: "This \(ThisDevice.name) cannot get notifications now. Try again."),
                status: 0)
        }
    }

    /// Apple gives the app another token now and then, and the member travels: once for each
    /// opening of the app the API is told again. One removed on the web stays removed.
    func renew() async {
        guard let device, await phone.isAllowed() else { return }
        guard let found = try? await api.pushDevices().devices else { return }
        guard let known = found.first(where: { $0.id == device }) else {
            self.device = nil
            phone.stop()
            return
        }
        guard let token = try? await phone.token() else { return }
        if known.endpoint.hasSuffix("/\(token)"), known.timeZone == TimeZone.current.identifier {
            return
        }
        try? await register(token)
        if self.device != device { try? await api.removePush(device) }
    }

    private func register(_ token: String) async throws {
        let mine = turn
        let made = try await api.addPush(token)
        if mine == turn { device = made.id }
    }

    func leave() async throws {
        guard let device else { return }
        try await api.removePush(device)
        self.device = nil
        phone.stop()
    }

    /// The session is over: the phone takes no more, also when the API could not be told.
    func forget() {
        turn += 1
        state = nil
        failure = nil
        if device != nil { phone.stop() }
        device = nil
        phone.show(badge: 0)
    }

    /// The number of new cards, on the app's icon.
    func show(badge: Int) {
        if device != nil { phone.show(badge: badge) }
    }
}

extension API {
    func pushKey() async throws -> PushKey { try await send("GET", ["push", "key"]) }
    func pushDevices() async throws -> PushDeviceList { try await send("GET", ["push", "devices"]) }

    func addPush(_ token: String) async throws -> PushDevice {
        try await send(
            "POST", ["push", "apps"],
            body: [
                "token": token, "service": AppEnvironment.push,
                "timeZone": TimeZone.current.identifier, "name": "The app on \(ThisDevice.name)",
            ])
    }

    func removePush(_ device: String) async throws {
        do {
            try await run("DELETE", ["push", "devices", device])
        } catch let failure as Failure where failure.status == 404 {
            // It was removed already.
        }
    }

    func testPush(to device: String) async throws -> PushTest {
        try await send("POST", ["push", "devices", device, "test"])
    }
}

// MARK: The phone itself

final class SystemPhone: Phone {
    func isAllowed() async -> Bool {
        await withCheckedContinuation { answer in
            UNUserNotificationCenter.current().getNotificationSettings { @Sendable settings in
                answer.resume(returning: settings.authorizationStatus == .authorized)
            }
        }
    }

    func ask() async throws -> Bool {
        try await withCheckedThrowingContinuation { answer in
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge]) {
                @Sendable isAllowed, error in
                if let error { answer.resume(throwing: error) } else { answer.resume(returning: isAllowed) }
            }
        }
    }

    func token() async throws -> String { try await AppDelegate.token() }

    func stop() {
        UIApplication.shared.unregisterForRemoteNotifications()
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        show(badge: 0)
    }

    func show(badge: Int) {
        UNUserNotificationCenter.current().setBadgeCount(badge) { @Sendable _ in }
    }
}

/// The system tells some things only to the application's delegate.
final class AppDelegate: NSObject, UIApplicationDelegate {
    private static var waiting: [CheckedContinuation<String, Error>] = []

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }

    /// Asks Apple's service for the token. Without a connection the system says nothing at all, so
    /// it is given up after a while.
    static func token() async throws -> String {
        let limit = Task {
            try await Task.sleep(for: .seconds(20))
            answer(.failure(Failure.unreachable))
        }
        defer { limit.cancel() }
        return try await withCheckedThrowingContinuation { answer in
            waiting.append(answer)
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    private static func answer(_ result: Result<String, Error>) {
        let asked = waiting
        waiting = []
        for one in asked { one.resume(with: result) }
    }

    func application(
        _ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data
    ) {
        Self.answer(.success(token.map { String(format: "%02x", $0) }.joined()))
    }

    func application(
        _ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        Self.answer(.failure(error))
    }
}

extension AppDelegate: UNUserNotificationCenterDelegate {
    /// While the app is open its own number says it.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler answer: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        answer([.badge])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler done: @escaping () -> Void
    ) {
        if response.notification.request.content.userInfo["open"] is String {
            Task { @MainActor in Doorbell.shared.way = .bulletin }
        }
        done()
    }
}

// MARK: Its screen

/// Membership's part for this phone.
struct NotificationsScreen: View {
    @Environment(AppModel.self) private var app
    @State private var isTesting = false
    /// What the switch was set to, while the phone and the API are told of it.
    @State private var wanted: Bool?

    private var model: Notifications { app.notifications }

    var body: some View {
        Loaded(thing: model.state, failure: model.failure, load: model.load) { state in
            Form {
                Group {
                    Section {
                        Toggle("Notify me on this \(ThisDevice.name)", isOn: isOn(state))
                            .disabled(model.isChanging || state == .notSetUp)
                        if state == .on {
                            Button(isTesting ? "Sending…" : "Send a test") { test() }
                                .rowAction()
                                .disabled(isTesting)
                        }
                        if state == .refused, let settings {
                            Link("Allow it in the \(ThisDevice.name)’s settings", destination: settings)
                        }
                    } footer: {
                        VStack(alignment: .leading, spacing: 8) {
                            if let failure = model.failure {
                                Text(failure.words).foregroundStyle(Ink.danger)
                            }
                            Text(words(state))
                        }
                        .groupWords()
                    }
                }
                .raisedRows()
            }
            .foregroundStyle(Ink.ink)
            .tint(Ink.action.color)
            .onPaper()
        }
        .navigationTitle(MembershipPart.notifications.words)
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
        // Back from the phone's settings.
        .onReceive(
            NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)
        ) { _ in Task { await model.load() } }
    }

    private var settings: URL? { URL(string: UIApplication.openNotificationSettingsURLString) }

    private func isOn(_ state: Notifications.State) -> Binding<Bool> {
        Binding {
            wanted ?? (state == .on)
        } set: { isOn in
            wanted = isOn
            Task {
                if isOn { await model.turnOn() } else { await model.turnOff() }
                wanted = nil
            }
        }
    }

    private func words(_ state: Notifications.State) -> String {
        switch state {
        case .notSetUp:
            String(localized: "Notifications to the app are not set up yet.")
        case .refused:
            String(localized: "This \(ThisDevice.name) does not let Ink & Wit notify you.")
        case .off, .on:
            String(
                localized:
                    "At most one a day, between 8:00 and 22:00, when the Librarian has put something new on the Bulletin. It says how many cards there are, and nothing of what they say."
            )
        }
    }

    private func test() {
        isTesting = true
        Task {
            defer { isTesting = false }
            let isSent = await model.test()
            app.notice = Notice(
                words: isSent
                    ? String(localized: "Sent. It shows once the app is not in front.")
                    : String(localized: "The test did not get through."))
        }
    }
}
