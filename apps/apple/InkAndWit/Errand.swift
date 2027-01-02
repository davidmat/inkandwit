import BackgroundTasks
import Network
import UIKit

/// The moment iOS gives an app now and then while it is not open, in which the library is brought in
/// step (decision 1401). iOS decides when, by how often the app is used.
enum Errand {
    /// `Info.plist` names it too.
    nonisolated static let name = "\(Bundle.main.bundleIdentifier ?? "app.inkandwit").refresh"

    /// Asks for the next one. One that was asked for before gives way to it.
    static func ask() {
        // Not on the main thread: the system may take its time to answer.
        Task.detached {
            let request = BGAppRefreshTaskRequest(identifier: name)
            request.earliestBeginDate = .now + 30 * 60
            // Refused in a simulator, and where the member turned Background App Refresh off.
            try? await BGTaskScheduler.shared.submitTaskRequest(request)
        }
    }

    /// Nobody is signed in: there is nothing to bring in step.
    static func cancel() { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: name) }

    static func run(_ app: AppModel) async {
        guard app.isSignedIn, app.isAllowed else { return }
        // Asked first: iOS can end this one at any moment.
        ask()
        if UIApplication.shared.applicationState == .background { app.left() }
        let isSparing = await isSparing()
        await orUntilStopped { await app.refreshUnseen(isSparing: isSparing) }
    }

    /// The phone is in Low Power Mode, or on a connection the member wants spared.
    private static func isSparing() async -> Bool {
        if ProcessInfo.processInfo.isLowPowerModeEnabled { return true }
        for await path in NWPathMonitor() { return path.isConstrained }
        return true
    }
}

/// Waits for what is done, and no longer than the caller is let: iOS closes an app that does not come
/// to an end when its time is up. What was begun goes on once the app runs again, and a change that
/// was being sent is still in the queue.
func orUntilStopped(_ work: @escaping @MainActor () async -> Void) async {
    let (end, say) = AsyncStream.makeStream(of: Void.self)
    Task {
        await work()
        say.finish()
    }
    for await _ in end {}
}
