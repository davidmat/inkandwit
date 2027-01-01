import MetricKit

/// Crashes and hangs, which the system tells of the next time the app is opened, or a day later.
final class SystemFaults: NSObject, MXMetricManagerSubscriber {
    static let shared = SystemFaults()

    /// Starts listening, and has faults sent as this member's app: only with their permission, like
    /// all that the app sends.
    func follow(for model: AppModel) {
        Faults.shared.carry { [weak model] faults in
            guard let model, model.isSignedIn, model.isAllowed else { throw Failure.unreachable }
            try await model.api.report(faults)
        }
        MXMetricManager.shared.add(self)
    }

    nonisolated func didReceive(_ payloads: [MXDiagnosticPayload]) {
        var found: [(Fault.What, AppVersion)] = []
        for payload in payloads {
            for crash in payload.crashDiagnostics ?? [] {
                found.append((.crash(Self.spot(crash.callStackTree)), Self.version(crash)))
            }
            for hang in payload.hangDiagnostics ?? [] {
                found.append((.hang(Self.spot(hang.callStackTree)), Self.version(hang)))
            }
        }
        Task { @MainActor [found] in
            for (what, version) in found { Faults.shared.note(what, in: version) }
        }
    }

    private nonisolated static func spot(_ tree: MXCallStackTree) -> Fault.Spot? {
        CallStack.spot(tree.jsonRepresentation())
    }

    /// The version it happened in, which may be older than this one.
    private nonisolated static func version(_ one: MXDiagnostic) -> AppVersion {
        AppVersion(version: one.applicationVersion, build: one.metaData.applicationBuildVersion)
    }
}
