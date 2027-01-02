import SwiftUI

/// Report a problem (decision 763): shares one page with the admin, after saying what is shared. It
/// needs a connection; what was typed stays here when there is none.
struct ReportSheet: View {
    let sharing: Sharing

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""
    @State private var isSending = false
    @State private var error: String?
    @State private var asksToDiscard = false

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        Text(
                            "This shares this one page with the admin for 30 days, so that the problem can be looked at: its address, the copy that was saved, the text read from it and where reading it went wrong."
                        )
                    } footer: {
                        Text("Nothing else in your library is shared, and you can stop sharing at any time.")
                            .groupWords()
                    }
                    Section {
                        TextField(
                            "What is wrong?", text: $note, prompt: Text("Optional"), axis: .vertical
                        )
                        .lineLimit(3...10)
                        .onChange(of: note) { note = Sharing.fitting(note) }
                    } header: {
                        GroupName(String(localized: "What is wrong?"))
                    } footer: {
                        if let error { Text(error).foregroundStyle(Ink.danger) }
                    }
                }
                .foregroundStyle(Ink.inkReading)
                .raisedRows()
            }
            .scrollDismissesKeyboard(.interactively)
            .onPaper()
            .navigationTitle("Report a problem")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", role: .close) {
                        if note.trimmed.isEmpty { dismiss() } else { asksToDiscard = true }
                    }
                    .barSign().keyboardShortcut(.cancelAction)
                    .confirmationDialog(
                        "What you wrote is not kept.", isPresented: $asksToDiscard,
                        titleVisibility: .visible
                    ) {
                        Button("Discard", role: .destructive) { dismiss() }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    SaveButton(
                        words: String(localized: "Share with the admin"), symbol: "arrow.up",
                        isSaving: isSending
                    ) {
                        send()
                    }
                    .disabled(isSending)
                }
            }
        }
        .partSheet()
        .interactiveDismissDisabled(isSending || !note.trimmed.isEmpty)
    }

    private func send() {
        isSending = true
        error = nil
        Task {
            defer { isSending = false }
            do {
                try await sharing.share(note)
                app.notice = Notice(words: String(localized: "Shared with the admin for 30 days.")) {
                    Task { await sharing.stop(saying: app) }
                }
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }
}

extension Sharing {
    /// Stops sharing and says so, or why it goes on.
    func stop(saying app: AppModel) async {
        do {
            try await stop()
            app.notice = Notice(words: String(localized: "No longer shared with the admin."))
        } catch { app.say(error) }
    }
}

/// Who can see a page that is shared, for how long, and the way to stop: in its details.
struct SharedRows: View {
    let sharing: Sharing
    let report: ItemReport

    @Environment(AppModel.self) private var app
    @State private var isStopping = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Shared until \(until)")
            Text(
                report.openedAt.map { String(localized: "The admin first opened it \(age(of: $0)).") }
                    ?? String(localized: "The admin has not opened it yet.")
            )
            .font(.meta).foregroundStyle(Ink.inkMuted)
        }
        Button("Stop sharing") {
            isStopping = true
            Task {
                await sharing.stop(saying: app)
                isStopping = false
            }
        }
        .rowAction()
        .disabled(isStopping)
    }

    private var until: String {
        Date(timeIntervalSince1970: report.until / 1000)
            .formatted(.dateTime.day().month(.wide))
    }
}
