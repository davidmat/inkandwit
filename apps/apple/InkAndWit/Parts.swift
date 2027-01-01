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
            Text(failure.words).foregroundStyle(Ink.inkMuted)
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
        // The system's own grey for these words is too pale on paper to read easily.
        ContentUnavailableView(
            title, systemImage: symbol, description: Text(words).foregroundStyle(Ink.inkMuted))
    }
}

extension View {
    /// In the middle of its page, and scrolled where large text makes it longer than that.
    func scrolledIfLong() -> some View {
        ScrollView { self }
            .defaultScrollAnchor(.center, for: .alignment)
            .scrollBounceBehavior(.basedOnSize)
    }

    /// The switch between the views of a list or a place, right under the bar. The edge is hard, so
    /// no row is read through it (decision 1125).
    func switchBar<Switch: View>(@ViewBuilder _ picker: () -> Switch) -> some View {
        safeAreaBar(edge: .top, spacing: 0) {
            picker()
                .pickerStyle(.segmented)
                .padding(.horizontal, Theme.margin)
                .padding(.vertical, 8)
        }
        .scrollEdgeEffectStyle(.hard, for: .top)
    }
}

/// Things beside each other in a row, and under each other for a member whose text is so large that
/// they would leave no room for the words (decision 1133).
struct Beside<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var size
    var alignment: VerticalAlignment = .center
    var spacing: CGFloat?
    @ViewBuilder let content: Content

    var body: some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(alignment: alignment, spacing: spacing))
        layout { content }
    }
}

/// So many lines and no more, except in very large text, where that would be a word or two.
private struct Lines: ViewModifier {
    @Environment(\.dynamicTypeSize) private var size
    let count: Int

    func body(content: Content) -> some View {
        content.lineLimit(size.isAccessibilitySize ? nil : count)
    }
}

extension View {
    func lines(_ count: Int) -> some View { modifier(Lines(count: count)) }
}

/// A row that leads out of the app: to the browser, where the member is signed in to the web app, or
/// to one of our public pages, which opens inside the app.
struct WebRow: View {
    let words: String
    let address: URL
    var isInApp = false
    @Environment(\.openURL) private var openURL

    init(_ words: String, _ address: URL) {
        self.words = words
        self.address = address
    }

    init(_ page: SitePage) {
        words = page.words
        address = page.address
        isInApp = true
    }

    var body: some View {
        Button {
            openURL(address, prefersInApp: isInApp)
        } label: {
            HStack(spacing: 8) {
                Text(words).foregroundStyle(Ink.ink)
                Spacer(minLength: 0)
                Image(systemName: "arrow.up.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Ink.inkMuted)
                    .accessibilityHidden(true)
            }
        }
        .accessibilityRemoveTraits(.isButton)
        .accessibilityAddTraits(.isLink)
    }
}

/// What the app says after something was done, over every page, for a few seconds.
struct NoticeBar: View {
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var isStill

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
                .transition(isStill ? AnyTransition.opacity : .move(edge: .bottom).combined(with: .opacity))
                .task(id: notice.id) {
                    AccessibilityNotification.Announcement(notice.words).post()
                    guard (try? await Task.sleep(for: .seconds(6))) != nil else { return }
                    if app.notice?.id == notice.id { app.notice = nil }
                }
            }
        }
        .animation(.snappy, value: app.notice?.id)
        // The one place that says it, so what is done feels the same wherever it is done.
        .sensoryFeedback(trigger: app.notice?.id) { _, now in
            guard now != nil, let notice = app.notice else { return nil }
            return notice.kind == .done ? .success : .error
        }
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
