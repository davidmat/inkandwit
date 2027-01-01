import UIKit

/// The system's own downloads, which go on when the app is left and when iOS ended it. Nothing is
/// loaded in Low Data Mode: it waits until that is over.
final class SystemDownloads: NSObject, Downloads {
    static let name = "app.inkandwit.recordings"
    /// The system waits to be told that what it woke the app for was dealt with.
    static var whenDone: (() -> Void)?

    var onEvent: (DownloadEvent) -> Void = { _ in }
    private var session: URLSession!

    override init() {
        super.init()
        let configuration = URLSessionConfiguration.background(withIdentifier: Self.name)
        configuration.allowsConstrainedNetworkAccess = false
        configuration.sessionSendsLaunchEvents = true
        configuration.httpShouldSetCookies = false
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }

    func begin(_ request: URLRequest, tag: String) {
        let task = session.downloadTask(with: request)
        task.taskDescription = tag
        task.resume()
    }

    func cancel(_ tag: String) {
        Task {
            for task in await session.allTasks where task.taskDescription == tag { task.cancel() }
        }
    }

    func running() async -> [String] {
        await session.allTasks.filter { $0.state == .running || $0.state == .suspended }
            .compactMap(\.taskDescription)
    }

    nonisolated private func tell(_ event: DownloadEvent) {
        Task { @MainActor in onEvent(event) }
    }
}

extension SystemDownloads: URLSessionDownloadDelegate {
    nonisolated func urlSession(
        _ session: URLSession, downloadTask task: URLSessionDownloadTask,
        didWriteData bytes: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite all: Int64
    ) {
        guard let tag = task.taskDescription else { return }
        tell(.came(tag: tag, bytes: Int(totalBytesWritten), all: all > 0 ? Int(all) : nil))
    }

    nonisolated func urlSession(
        _ session: URLSession, downloadTask task: URLSessionDownloadTask,
        didFinishDownloadingTo location: URL
    ) {
        guard let tag = task.taskDescription else { return }
        // It is gone once this returns, so it is taken out of there first.
        let ending = task.originalRequest?.url?.pathExtension ?? ""
        let file = URL.temporaryDirectory.appending(
            path: UUID().uuidString + (ending.isEmpty ? "" : ".\(ending)"))
        do { try FileManager.default.moveItem(at: location, to: file) } catch {
            return tell(.failed(tag: tag))
        }
        let response = task.response as? HTTPURLResponse
        tell(
            .arrived(
                tag: tag, file: file, status: response?.statusCode ?? 0, type: response?.mimeType))
    }

    nonisolated func urlSession(
        _ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?
    ) {
        guard let error, (error as? URLError)?.code != .cancelled, let tag = task.taskDescription
        else { return }
        tell(.failed(tag: tag))
    }

    nonisolated func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        Task { @MainActor in
            Self.whenDone?()
            Self.whenDone = nil
        }
    }
}

extension AppDelegate {
    /// iOS woke the app for a recording that arrived. The library, made with the app, hears of it.
    @objc func application(
        _ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        if identifier == SystemDownloads.name {
            SystemDownloads.whenDone = completionHandler
        } else {
            completionHandler()
        }
    }
}
