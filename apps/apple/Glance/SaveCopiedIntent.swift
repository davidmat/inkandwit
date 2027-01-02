import AppIntents

/// Saves the link that was copied, for the control in Control Center, on the Lock Screen and on the
/// Action button. It opens the app first: iOS lets no app read what was copied while it is not on
/// the screen (decision 1583). Both the app and its widgets hold it, which is how a control may open
/// the app; it runs in the app.
nonisolated struct SaveCopiedIntent: AppIntent {
    static let title: LocalizedStringResource = "Save the copied link"
    static let description = IntentDescription("Opens the app and saves the link you copied.")
    /// The control is its place; in Shortcuts "Add a link" takes one.
    static let isDiscoverable = false
    static let supportedModes: IntentModes = .foreground

    /// Set by the app when it starts.
    @MainActor static var run: () -> Void = {}

    @MainActor func perform() async throws -> some IntentResult {
        Self.run()
        return .result()
    }
}
