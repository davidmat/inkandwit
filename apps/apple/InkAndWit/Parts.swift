import SwiftUI

/// What could not be loaded, in the place of it, with Try again. Being offline is no fault
/// (decision 832), so it is said in the quiet ink.
struct FailureView: View {
    let failure: Failure
    let retry: () async -> Void

    var body: some View {
        VStack(spacing: 14) {
            Text(failure.words)
                .font(.label)
                .foregroundStyle(failure.isOffline ? Ink.inkMuted : Ink.danger)
                .multilineTextAlignment(.center)
            Button("Try again") { Task { await retry() } }.buttonStyle(FilledButton())
        }
        .padding(24)
    }
}

/// What the app says after something was done, over every page, for a few seconds.
struct NoticeBar: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        ZStack {
            if let notice = app.notice {
                HStack(spacing: 12) {
                    Text(notice.words).font(.label).lineLimit(2)
                    Spacer(minLength: 0)
                    if notice.undo != nil {
                        Button("Undo") { Task { await app.undo(notice) } }
                            .font(.display(15, .bold, relativeTo: .subheadline))
                            .frame(minWidth: 44, minHeight: 44)
                    }
                }
                .foregroundStyle(Ink.onAction)
                .padding(.horizontal, 16)
                .frame(minHeight: 52)
                .background(Ink.action, in: RoundedRectangle(cornerRadius: 14))
                .padding(.horizontal, 16)
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .task(id: notice.id) {
                    AccessibilityNotification.Announcement(notice.words).post()
                    guard (try? await Task.sleep(for: .seconds(6))) != nil else { return }
                    if app.notice?.id == notice.id { app.notice = nil }
                }
            }
        }
        .animation(.snappy, value: app.notice?.id)
    }
}
