import SwiftUI

/// The share sheet's one page: what became of what was shared.
struct ShareScreen: View {
    let model: ShareModel
    let close: () -> Void

    var body: some View {
        VStack(spacing: 20) {
            Spacer(minLength: 0)
            symbol
                .frame(width: 88, height: 88)
                .risoCard(focal: true)
                .accessibilityHidden(true)
            Text(words)
                .font(.heading)
                .foregroundStyle(Ink.ink)
                .multilineTextAlignment(.center)
            if model.state == .waiting {
                Text("It is on this iPhone, and is saved to your library when you next open Ink & Wit.")
                    .font(.meta)
                    .foregroundStyle(Ink.inkMuted)
                    .multilineTextAlignment(.center)
            }
            Spacer(minLength: 0)
            // Leaving ends the share sheet, and what it was still sending with it.
            Button(action: close) {
                Text(model.state == .saving ? "Cancel" : "Close").frame(maxWidth: .infinity)
            }
                .buttonStyle(FilledButton())
        }
        .padding(Theme.margin)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Ink.paper.color.ignoresSafeArea())
        .onChange(of: model.state) { AccessibilityNotification.Announcement(words).post() }
    }

    @ViewBuilder private var symbol: some View {
        switch model.state {
        case .saving: ProgressView().tint(Ink.ink.color)
        case .saved: mark("checkmark")
        case .waiting: mark("wifi.slash")
        case .refused: mark("exclamationmark")
        }
    }

    private func mark(_ name: String) -> some View {
        Image(systemName: name).font(.system(size: 34, weight: .bold)).foregroundStyle(Ink.ink)
    }

    private var words: String {
        switch model.state {
        case .saving: "Saving…"
        case .saved(let words), .refused(let words): words
        case .waiting: "No connection."
        }
    }
}
