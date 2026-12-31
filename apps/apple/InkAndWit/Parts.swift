import SwiftUI

/// What could not be loaded, in the place of it, with Try again. Being offline is no fault
/// (decision 832), so it is told apart from one.
struct FailureView: View {
    let failure: Failure
    let retry: () async -> Void

    var body: some View {
        ContentUnavailableView {
            Label(
                failure.isOffline ? "No connection" : "Not loaded",
                systemImage: failure.isOffline ? "wifi.slash" : "exclamationmark.triangle")
        } description: {
            Text(failure.words)
        } actions: {
            Button("Try again") { Task { await retry() } }.buttonStyle(FilledButton())
        }
    }
}

/// The one state a list shows while it has no rows.
struct NothingHere: View {
    let title: String
    let symbol: String
    let words: String

    var body: some View {
        ContentUnavailableView(title, systemImage: symbol, description: Text(words))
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
                        Button("Undo") { app.undo(notice) }
                            .fontWeight(.semibold)
                            .foregroundStyle(Ink.link)
                            .frame(minWidth: 44, minHeight: 44)
                    }
                }
                .foregroundStyle(Ink.ink)
                .padding(.horizontal, 20)
                .padding(.vertical, 4)
                .frame(minHeight: 52)
                .floating()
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

/// Saves or sends what a sheet or a page holds: the one filled sign at the end of its bar.
struct SaveButton: View {
    var words = "Save"
    var symbol = "checkmark"
    var isSaving = false
    let save: () -> Void

    var body: some View {
        Button(role: .confirm, action: save) {
            Label(isSaving ? "Saving…" : words, systemImage: symbol).onFill()
        }
        .prominentGlass()
    }
}
