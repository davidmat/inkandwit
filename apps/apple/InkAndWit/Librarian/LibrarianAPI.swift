import Foundation

/// What the log of changes asks of the API.
extension API {
    /// What was changed for the member, newest first: all of it, or one place's or one role's.
    func activity(
        about: ChangedPlace? = nil, by role: ActivityRole? = nil, before: String? = nil
    ) async throws -> ActivityList {
        try await send(
            "GET", ["activity"],
            query: ["about": about?.rawValue, "role": role?.rawValue, "before": before])
    }

    /// Takes a change back. Answers the change as it then is.
    func takeBack(_ change: String) async throws -> Activity {
        try await send("POST", ["activity", change, "undo"])
    }
}
