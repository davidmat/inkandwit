import SwiftUI
import UIKit

/// Chat: the one conversation with the Librarian. An answer appears as it is written, and is kept,
/// so it is there whole when the app is opened again.
struct ChatView: View {
    @Environment(LibrarianModel.self) private var librarian
    @Environment(\.scenePhase) private var phase
    @State private var position = ScrollPosition(edge: .bottom)
    /// The end of the conversation is out of sight.
    @State private var isAway = false
    @FocusState private var isTyping: Bool

    private var chat: ChatModel { librarian.chat }

    /// Ways to begin, for who has not asked anything yet.
    private static let starters = [
        String(localized: "What did I save this week?"), String(localized: "Which of my sources disagree?"),
        String(localized: "What have I highlighted lately?"),
    ]

    /// A question asked after it, or an answer still being written, takes nothing away from it.
    private var lastAnswer: String? { chat.messages?.last(where: \.isSourced)?.id }

    var body: some View {
        conversation
            .reportsBars()
            .onPaper()
            .overlay { state }
            .safeAreaBar(edge: .bottom, spacing: 0) { composer }
            // The conversation ends at the field: no line of it is read through the field or the tabs.
            .scrollEdgeEffectStyle(.hard, for: .bottom)
            .sensoryFeedback(trigger: chat.finished) { _, answer in
                answer?.status == .failed ? SensoryFeedback.error : SensoryFeedback.success
            }
            .onChange(of: chat.finished) { _, answer in
                guard let answer else { return }
                let words: String =
                    answer.status == .failed
                    ? String(localized: "The Librarian could not answer.")
                    : String(localized: "The Librarian answered.")
                AccessibilityNotification.Announcement(words).post()
            }
            .onChange(of: chat.subject?.id, initial: true) {
                if chat.subject != nil { isTyping = true }
            }
            .onDisappear { chat.keepDraft() }
            .task(id: phase) {
                if phase == .active { await chat.load() } else { chat.keepDraft() }
            }
    }

    private var conversation: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
                ForEach(days, id: \.first?.id) { day in
                    Text(dayWords(day[0].createdAt))
                        .font(.meta)
                        .foregroundStyle(Ink.inkMuted)
                        .frame(maxWidth: .infinity)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(day) { MessageView(message: $0, isLast: $0.id == lastAnswer) }
                }
            }
            .padding(.horizontal, Theme.margin)
            .padding(.vertical, 12)
        }
        .readableRows()
        .defaultScrollAnchor(.bottom)
        .scrollPosition($position)
        .onScrollGeometryChange(for: Bool.self) { place in
            place.contentSize.height - place.visibleRect.maxY > 300
        } action: { _, isFar in
            isAway = isFar
        }
        .overlay(alignment: .bottom) { toTheEnd }
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: chat.shown?.count) { before, _ in
            // The conversation opens at its end; only a new message is scrolled to.
            withAnimation(before == nil ? nil : .default) { position.scrollTo(edge: .bottom) }
        }
    }

    /// The messages by the day they were written, said once over the first of them.
    private var days: [[ChatMessage]] {
        (chat.shown ?? []).reduce(into: []) { days, message in
            if let last = days.last?.last, dayWords(last.createdAt) == dayWords(message.createdAt) {
                days[days.count - 1].append(message)
            } else {
                days.append([message])
            }
        }
    }

    @ViewBuilder private var state: some View {
        if let messages = chat.shown {
            if messages.isEmpty { beginning }
        } else if let failure = chat.failure {
            FailureView(failure: failure) { await chat.load() }
        } else {
            ProgressView("Loading…")
        }
    }

    private var beginning: some View {
        ContentUnavailableView {
            Label("Ask the Librarian", systemImage: "bubble.left.and.text.bubble.right")
        } description: {
            Text("Ask about your library, or say what to do. A conversation is kept for 7 days.")
                .foregroundStyle(Ink.inkMuted)
        } actions: {
            ForEach(Self.starters, id: \.self) { words in
                // In the field and not sent, so that it can be made the member's own.
                Button(words) {
                    chat.draft = words
                    isTyping = true
                }
                .buttonStyle(PaleButton())
            }
        }
        .scrolledIfLong()
        .scrollDismissesKeyboard(.interactively)
    }

    /// Back to the newest words, once the member scrolled up from them.
    private var toTheEnd: some View {
        ZStack {
            if isAway {
                Button {
                    withAnimation { position.scrollTo(edge: .bottom) }
                } label: {
                    Label("To the newest message", systemImage: "chevron.down")
                        .labelStyle(.iconOnly)
                        .fontWeight(.semibold)
                        .frame(width: 44, height: 44)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .circle)
                .padding(.bottom, 8)
                .transition(.scale.combined(with: .opacity))
            }
        }
        .animation(.snappy, value: isAway)
    }

    private var composer: some View {
        @Bindable var chat = librarian.chat
        return VStack(alignment: .leading, spacing: 0) {
            // With no conversation to show, the failure stands in its place.
            if let failure = chat.failure, chat.messages != nil {
                Text(failure.words).font(.meta)
                    .foregroundStyle(failure.isOffline ? Ink.inkMuted : Ink.danger)
                    .padding(.top, 12)
            }
            if let subject = chat.subject {
                HStack(spacing: 8) {
                    Text("About the card: “\(subject.body)”").font(.meta).lines(2)
                        .foregroundStyle(Ink.inkMuted)
                    Spacer(minLength: 0)
                    Button("Not about this card", systemImage: "xmark") { chat.subject = nil }
                        .labelStyle(.iconOnly)
                        .frame(minWidth: 44, minHeight: 44)
                        .foregroundStyle(Ink.ink)
                }
            }
            HStack(alignment: .bottom, spacing: 8) {
                TextField("What have I saved about…", text: $chat.draft, axis: .vertical)
                    .lineLimit(1...6)
                    .focused($isTyping)
                    .padding(.vertical, 12)
                    .accessibilityLabel("Message the Librarian")
                // As in Messages, there once there is something to send.
                if !isBlank {
                    Button {
                        Task { await chat.send() }
                    } label: {
                        Label("Send", systemImage: "arrow.up").fontWeight(.semibold)
                            .foregroundStyle(Ink.onAction)
                    }
                    .labelStyle(.iconOnly)
                    .keyboardShortcut(.return, modifiers: .command)
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.circle)
                    .tint(Ink.action.color)
                    .frame(minWidth: 44, minHeight: 44)
                    .disabled(chat.isSending)
                    .transition(.scale.combined(with: .opacity))
                }
            }
            .animation(.snappy, value: isBlank)
        }
        .padding(.leading, 18)
        .padding(.trailing, isBlank ? 18 : 4)
        .padding(.vertical, 2)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 26))
        .frame(maxWidth: ThisDevice.isPad ? 720 : nil)
        .padding(.horizontal, Theme.margin)
        .padding(.vertical, 8)
    }

    private var isBlank: Bool {
        chat.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

/// "Today", "Yesterday", then the day.
func dayWords(_ time: Double) -> String {
    let date = Date(timeIntervalSince1970: time / 1000)
    if Calendar.current.isDateInToday(date) { return String(localized: "Today") }
    if Calendar.current.isDateInYesterday(date) { return String(localized: "Yesterday") }
    return date.formatted(.dateTime.weekday(.wide).day().month(.wide))
}

private struct MessageView: View {
    let message: ChatMessage
    /// The newest answer with sources. What can be done with an answer stands under it; an older one
    /// has it in its menu, so that a long talk is not full of the same words (decision 1134).
    let isLast: Bool

    @Environment(AppModel.self) private var app
    @Environment(LibrarianModel.self) private var librarian
    @State private var isSaving = false
    @State private var showsAllSources = false

    var body: some View {
        if message.author == .owner {
            own
        } else {
            other
        }
    }

    private var own: some View {
        VStack(alignment: .leading, spacing: 6) {
            subject
            Text(message.body).textSelection(.enabled)
        }
        .foregroundStyle(Ink.onAction)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(Ink.action, in: RoundedRectangle(cornerRadius: 20))
        .opacity(isLeaving ? 0.6 : 1)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 40)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("You said: \(message.body)")
        .accessibilityValue(isLeaving ? "Sending" : "")
    }

    private var isLeaving: Bool { librarian.chat.leaving?.id == message.id }

    @ViewBuilder private var subject: some View {
        if let subject = message.subject {
            Text("About the card: “\(subject.body)”").font(.meta).lines(2)
        }
    }

    private var isWriting: Bool { librarian.chat.isWriting(message) }

    private var other: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 6) {
                Text(author).foregroundStyle(Ink.ink)
                Text(time).foregroundStyle(Ink.inkMuted)
                Spacer(minLength: 8)
                if message.status == .done, !message.body.isEmpty { others }
            }
            .font(.meta)
            if !message.body.isEmpty { ChatText(message.body, isWriting: isWriting) }
            if isWriting {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    // What it did last, in one place: a long search is not a growing list.
                    Text(
                        message.body.isEmpty
                            ? message.steps.last ?? String(localized: "Thinking…")
                            : String(localized: "Writing…")
                    )
                    .font(.meta)
                    .foregroundStyle(Ink.inkMuted)
                    .contentTransition(.opacity)
                }
                .animation(.default, value: message.steps.count)
            } else if message.status == .failed {
                Text(
                    message.body.isEmpty
                        ? "The Librarian could not answer." : "The Librarian could not finish this answer."
                )
                .font(.label)
                .foregroundStyle(Ink.danger)
                if canAskAgain {
                    Button("Ask again") { Task { await librarian.chat.askAgain(message) } }
                        .buttonStyle(PaleButton())
                }
            } else if !message.isFinished {
                Text("The rest of this answer comes when you are online.").font(.meta)
                    .foregroundStyle(Ink.inkMuted)
            }
            if !sources.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(shownSources) { source in
                        NavigationLink(value: source.target) {
                            SourceLabel(
                                title: source.title,
                                kind: source.isPage ? String(localized: "Page") : String(localized: "Item"),
                                symbol: source.isPage ? "book.closed" : "doc.text",
                                note: source.note)
                        }
                    }
                    if shownSources.count < sources.count {
                        Button("\(sources.count - shownSources.count) more sources") {
                            withAnimation(.snappy) { showsAllSources = true }
                        }
                        .buttonStyle(QuietButton())
                    }
                }
            }
            if let outside = message.outside {
                VStack(alignment: .leading, spacing: 6) {
                    Text("From outside the library").font(.headline).foregroundStyle(Ink.ink)
                    ChatText(outside)
                }
                .boxed()
            }
            ForEach(message.cards) { CardView(card: $0, isInChat: true) }
            page
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var others: some View {
        Menu {
            Button("Copy", systemImage: "doc.on.doc") {
                UIPasteboard.general.string = ChatText.plain(message.body)
            }
            if message.canBeKept { Button("Save as a page", systemImage: "book.closed", action: keep) }
        } label: {
            MoreSign()
        }
        .tint(.secondary)
        .inSmallLine()
        .disabled(isSaving)
    }

    private func keep() {
        isSaving = true
        Task {
            defer { isSaving = false }
            do { try await librarian.chat.save(message) } catch { app.say(error) }
        }
    }

    /// Only the end of the conversation is taken up again.
    private var canAskAgain: Bool {
        let chat = librarian.chat
        return !chat.isSending && chat.messages?.last?.id == message.id
            && chat.question(of: message) != nil
    }

    /// An answer with sources can be kept as a page of the Encyclopedia.
    @ViewBuilder private var page: some View {
        if let page = message.pageId {
            NavigationLink("Open its page", value: LibraryPlace.page(page))
                .buttonStyle(QuietButton())
        } else if message.canBeKept, isLast || isSaving {
            Button(isSaving ? "Saving…" : "Save as a page", action: keep)
                .buttonStyle(QuietButton())
                .disabled(isSaving)
        }
    }

    private var author: String {
        switch message.author {
        case .librarian: String(localized: "Librarian")
        default:
            String(
                localized: "\(message.authorName ?? String(localized: "An assistant")) (connected assistant)")
        }
    }

    private var time: String {
        Date(timeIntervalSince1970: message.createdAt / 1000)
            .formatted(date: .omitted, time: .shortened)
    }

    private var sources: [ChatSource] { ChatSource.of(message.citations) }

    /// An answer that rests on many things names the first of them. One more is no longer than the
    /// words that would hide it.
    private var shownSources: [ChatSource] {
        let all = sources
        return showsAllSources || all.count <= 4 ? all : Array(all.prefix(3))
    }
}

extension ChatMessage {
    /// An answer with sources can be kept as a page of the Encyclopedia, once.
    fileprivate var canBeKept: Bool { pageId == nil && isSourced }

    fileprivate var isSourced: Bool {
        author == .librarian && status == .done && !citations.isEmpty
    }
}

/// What an answer rests on, once for each item or page, however many of its highlights it cites.
struct ChatSource: Identifiable, Equatable {
    var place: LibraryPlace
    var title: String
    var highlights: Int
    /// The one highlight it cites, when it is one.
    var highlight: String?
    var id: LibraryPlace { place }

    /// What it opens: an item at the passage the answer rests on, when that is one passage.
    var target: LibraryPlace {
        guard case .item(let item, _) = place, let highlight else { return place }
        return .item(item, at: highlight)
    }

    var isPage: Bool { if case .page = place { true } else { false } }
    var note: String? {
        switch highlights {
        case 0: nil
        case 1: String(localized: "1 highlight")
        default: String(localized: "\(highlights) highlights")
        }
    }

    static func of(_ citations: [Citation]) -> [ChatSource] {
        citations.reduce(into: []) { found, citation in
            let place: LibraryPlace =
                citation.type == "page"
                ? .page(citation.id) : .item(citation.itemId ?? citation.id)
            let count = citation.type == "highlight" ? 1 : 0
            if let at = found.firstIndex(where: { $0.place == place }) {
                found[at].highlights += count
                if count == 1 {
                    found[at].highlight = found[at].highlights == 1 ? citation.id : nil
                }
            } else {
                found.append(
                    ChatSource(
                        place: place, title: citation.title ?? String(localized: "Untitled"),
                        highlights: count,
                        highlight: count == 1 ? citation.id : nil))
            }
        }
    }
}
