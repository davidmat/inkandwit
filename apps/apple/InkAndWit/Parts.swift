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
    /// no row is read through it (decision 1125), nor through the place's name over it (`heading`).
    func switchBar<Switch: View>(heading: String? = nil, @ViewBuilder _ picker: () -> Switch) -> some View {
        let picker = picker()
        let bar = VStack(spacing: 0) {
            if let heading { Heading(words: heading) }
            picker
                .pickerStyle(.segmented)
                .padding(.horizontal, Theme.margin)
                .frame(maxWidth: ThisDevice.isPad ? Theme.readable : nil)
                .padding(.vertical, 8)
        }
        // A trial of what iOS 27 presses, taken away again.
        return Group {
            switch UserDefaults.standard.integer(forKey: "trial") {
            case 1: safeAreaInset(edge: .top, spacing: 0) { bar }.scrollEdgeEffectStyle(.hard, for: .top)
            case 2: safeAreaBar(edge: .top, spacing: 0) { bar }
            case 3:
                safeAreaBar(edge: .top, spacing: 0) { bar.frame(maxWidth: .infinity).contentShape(.rect) }
                    .scrollEdgeEffectStyle(.hard, for: .top)
            case 4: safeAreaBar(edge: .top, spacing: 0) { bar }.scrollEdgeEffectStyle(.soft, for: .top)
            case 5: scrollEdgeEffectStyle(.hard, for: .top).safeAreaBar(edge: .top, spacing: 0) { bar }
            case 6: safeAreaInset(edge: .top, spacing: 0) { bar.background(.bar) }
            default: safeAreaBar(edge: .top, spacing: 0) { bar }.scrollEdgeEffectStyle(.hard, for: .top)
            }
        }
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

/// A row that leads out of the app, to the browser: to the web app, where the member is signed in,
/// or to one of our public pages.
struct WebRow: View {
    let words: String
    let address: URL
    @Environment(\.openURL) private var openURL

    init(_ words: String, _ address: URL) {
        self.words = words
        self.address = address
    }

    init(_ page: SitePage) {
        words = page.words
        address = page.address
    }

    var body: some View {
        Button {
            openURL(address)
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

extension View {
    /// Says how much of the screen the bars under this one take, the tab bar and what is over it or the
    /// bar of a reader, so that the notice stands clear of them (decision 1402). It goes on the part
    /// that the bars cover: a screen with a bar of its own says it inside that one.
    func reportsBars() -> some View { modifier(Bars()) }
}

private struct Bars: ViewModifier {
    @Environment(AppModel.self) private var app
    @State private var id = UUID()
    @State private var height: CGFloat = 0
    @State private var isShown = false

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGFloat.self) {
                $0.safeAreaInsets.bottom
            } action: { now in
                height = now
                if isShown { app.bars[id] = now }
            }
            .onAppear {
                isShown = true
                app.bars[id] = height
            }
            .onDisappear {
                isShown = false
                app.bars[id] = nil
            }
    }
}

/// The notice over the tabs, right above the highest bar that is there, and above the keyboard. Both
/// are counted from the end of the screen, so it takes no room of its own into account.
struct NoticeOverBars: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 0)
            NoticeBar().padding(.bottom, (app.bars.values.max() ?? 0) + 8)
        }
        .frame(maxWidth: .infinity)
        .ignoresSafeArea(.all, edges: .bottom)
    }
}

/// What the app says after something was done, over every page, for a few seconds. One with Undo stays
/// for a member who uses VoiceOver or Switch Control, until it is used, dismissed or replaced: their way
/// to the button takes longer than that (WCAG 2.2.1, decision 1402).
struct NoticeBar: View {
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var isStill
    @Environment(\.accessibilityVoiceOverEnabled) private var isHeard
    @Environment(\.accessibilitySwitchControlEnabled) private var isSwitched

    private struct Shown: Hashable {
        var id: UUID
        var stays: Bool
    }

    private func stays(_ notice: Notice) -> Bool {
        #if DEBUG
            // No test can turn VoiceOver on: `-voiceover YES`.
            if UserDefaults.standard.bool(forKey: "voiceover") { return notice.undo != nil }
        #endif
        return notice.undo != nil && (isHeard || isSwitched)
    }

    var body: some View {
        ZStack {
            if let notice = app.notice {
                bar(notice)
                    .transition(
                        isStill ? AnyTransition.opacity : .move(edge: .bottom).combined(with: .opacity)
                    )
                    .onChange(of: notice.id, initial: true) {
                        AccessibilityNotification.Announcement(notice.words).post()
                    }
                    .task(id: Shown(id: notice.id, stays: stays(notice))) {
                        guard !stays(notice), (try? await Task.sleep(for: .seconds(6))) != nil
                        else { return }
                        dismiss(notice)
                    }
            }
        }
        .animation(.snappy, value: app.notice?.id)
        // The one place that says it, so what is done feels the same wherever it is done.
        .sensoryFeedback(trigger: app.notice?.id) { _, now in
            guard now != nil, let notice = app.notice else { return nil }
            return switch notice.kind {
            case .done: .success
            case .failed: .error
            case .moved: nil
            }
        }
    }

    private func bar(_ notice: Notice) -> some View {
        // Very large text has the whole width, with its buttons under it.
        Beside(spacing: 12) {
            Text(notice.words).font(.label).lines(2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityActions {
                    if notice.undo != nil {
                        Button(notice.undoes) { app.undo(notice) }
                        Button("Dismiss") { dismiss(notice) }
                    }
                }
            if notice.undo != nil {
                HStack(spacing: 12) {
                    Button(notice.undoes) { app.undo(notice) }
                        .fontWeight(.semibold)
                        .foregroundStyle(Ink.link)
                        .frame(minWidth: 44, minHeight: 44)
                    // Only a notice with Undo stays, so only that one has to be put away.
                    if stays(notice) {
                        Button("Dismiss", systemImage: "xmark") { dismiss(notice) }
                            .labelStyle(.iconOnly)
                            .frame(minWidth: 44, minHeight: 44)
                    }
                }
            }
        }
        .foregroundStyle(Ink.ink)
        .padding(.leading, 20)
        .padding(.trailing, stays(notice) ? 4 : 20)
        .padding(.vertical, 4)
        .frame(minHeight: 52)
        .floating()
        .frame(maxWidth: 560)
        .padding(.horizontal, 16)
    }

    private func dismiss(_ notice: Notice) {
        if app.notice?.id == notice.id { app.notice = nil }
    }
}

/// Saves or sends what a sheet or a page holds: the one filled sign at the end of its bar.
struct SaveButton: View {
    var words = String(localized: "Save")
    var symbol = "checkmark"
    var isSaving = false
    let save: () -> Void

    var body: some View {
        Button(role: .confirm, action: save) {
            Label(isSaving ? "Saving…" : words, systemImage: symbol).onFill()
        }
        .prominentGlass()
        .keyboardShortcut(.return, modifiers: .command)
    }
}
