import SwiftUI

/// The share sheet's one page: what became of what was shared.
struct ShareScreen: View {
    let model: ShareModel
    let close: () -> Void

    var body: some View {
        NavigationStack {
            ContentUnavailableView {
                Label {
                    Text(words)
                } icon: {
                    sign
                }
            } description: {
                if model.state == .waiting {
                    Text("It is on this iPhone, and is saved to your library when you next open Ink & Wit.")
                }
            }
            .onPaper()
            .navigationTitle("Ink & Wit")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                // Leaving ends the share sheet, and what it was still sending with it.
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", role: .close, action: close).barSign()
                }
            }
        }
        .sensoryFeedback(trigger: model.state) { _, now in
            switch now {
            case .saving: nil
            case .saved: .success
            case .waiting: .warning
            case .refused: .error
            }
        }
        .onChange(of: model.state) { AccessibilityNotification.Announcement(words).post() }
    }

    @ViewBuilder private var sign: some View {
        switch model.state {
        case .saving: ProgressView().controlSize(.large)
        case .saved: Image(systemName: "checkmark.circle.fill").foregroundStyle(Ink.success)
        case .waiting: Image(systemName: "wifi.slash")
        case .refused: Image(systemName: "exclamationmark.circle")
        }
    }

    private var words: String {
        switch model.state {
        case .saving: "Saving…"
        case .saved(let words), .refused(let words): words
        case .waiting: "No connection."
        }
    }
}
