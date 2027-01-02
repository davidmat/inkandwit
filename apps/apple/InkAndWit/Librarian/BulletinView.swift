import SwiftUI

/// The board: one card for each thing the Librarian found, did or asks.
struct BulletinView: View {
    @Environment(LibrarianModel.self) private var librarian

    var body: some View { Board(model: librarian.bulletin, isHistory: false) }
}

/// The cards that left the board, each with how it ended.
struct HistoryScreen: View {
    @Environment(AppModel.self) private var app

    var body: some View { History(library: app.library) }

    private struct History: View {
        @State private var model: BulletinModel

        init(library: Library) {
            _model = State(wrappedValue: BulletinModel(library: library, isHistory: true))
        }

        var body: some View {
            Board(model: model, isHistory: true)
                .navigationTitle("Earlier cards")
                .navigationBarTitleDisplayMode(.inline)
        }
    }
}

private struct Board: View {
    let model: BulletinModel
    let isHistory: Bool

    @Environment(\.scenePhase) private var phase

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                ForEach(model.cards ?? []) { card in
                    BoardCard(card: card, isHistory: isHistory) { model.saw(card) }
                }
                if model.hasMore {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .id(model.cards?.count)
                        .task { await model.more() }
                } else if model.isCutShort {
                    Button("Load more cards") { model.again() }
                        .buttonStyle(QuietButton())
                        .frame(maxWidth: .infinity)
                }
                if model.cards != nil, !isHistory { beside }
            }
            .padding(.horizontal, Theme.margin)
            .padding(.vertical, 12)
            // A card that is done folds, and those under it move up.
            .animation(.snappy, value: model.cards?.map(\.state))
        }
        .readableRows()
        .onPaper()
        .overlay { state }
        .refreshable { await model.load() }
        .task(id: phase) { if phase == .active { await model.load() } }
    }

    private var beside: some View {
        VStack(alignment: .leading, spacing: 0) {
            NavigationLink(value: LibraryPlace.history) {
                Label("Cards that left the board", systemImage: "clock.arrow.circlepath")
                    .frame(minHeight: 44)
            }
            NavigationLink(value: LibraryPlace.changes()) {
                Label("What the Librarian changed", systemImage: "checklist")
                    .frame(minHeight: 44)
            }
        }
        .foregroundStyle(Ink.link)
    }

    /// The one state the board shows while it has no cards.
    @ViewBuilder private var state: some View {
        if model.cards?.isEmpty == true {
            NothingHere(
                title: isHistory
                    ? String(localized: "No earlier cards") : String(localized: "Nothing on the board"),
                symbol: "rectangle.stack",
                words: isHistory
                    ? String(localized: "No cards have left the board yet.")
                    : String(
                        localized:
                            "The Librarian posts a card for what it found and did. Untouched cards fade after 7 days."
                    )
            )
            // The links under the board stay in reach.
            .allowsHitTesting(false)
        } else if model.cards == nil {
            if let failure = model.failure {
                FailureView(failure: failure) { await model.load() }
            } else {
                ProgressView("Loading…")
            }
        }
    }
}

/// A card on the board, which says when it was looked at.
private struct BoardCard: View {
    let card: Card
    let isHistory: Bool
    let saw: () -> Void

    @State private var isInSight = false

    var body: some View {
        CardView(card: card, isFolding: !isHistory)
            .onScrollVisibilityChange(threshold: 0.3) { isInSight = $0 }
            .task(id: isInSight) {
                guard isInSight, (try? await Task.sleep(for: .seconds(1.5))) != nil else { return }
                saw()
            }
    }
}

/// One card, on the board or under an answer in Chat: its kind, what it says, what it is about and
/// what can be done with it.
struct CardView: View {
    let card: Card
    /// Under an answer: Chat is where the member is already.
    var isInChat = false
    /// On the board a card that is done is two lines and how it ended. All of it stays in the list of
    /// those that left.
    var isFolding = false

    @Environment(AppModel.self) private var app
    @Environment(LibrarianModel.self) private var librarian
    /// A recall card keeps its answer hidden until it is asked for (decision 328).
    @State private var isRevealed = false
    @State private var isBusy = false
    @State private var error: String?
    /// The item an action led to.
    @State private var made: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            head
            if let found = card.acquisition { acquisition(found) }
            Text(card.body)
                .font(.prose)
                .foregroundStyle(Ink.inkReading)
                .lineLimit(isFolded ? 2 : nil)
                .fixedSize(horizontal: false, vertical: true)
            if !card.lines.isEmpty, !isFolded { lines }
            if card.kind == .recall, let answer = card.answer, !isHidden, !isFolded {
                quote(answer, marked: true)
            }
            if !isHidden, !isFolded {
                ForEach(sides) { side($0) }
                ForEach(quotes) { quote($0.label ?? "", marked: false) }
                if !links.isEmpty {
                    VStack(alignment: .leading, spacing: 0) { ForEach(links) { link($0) } }
                }
            }
            if card.isOnBoard {
                actions
            } else if let made {
                NavigationLink("Open the item", value: LibraryPlace.item(made))
                    .foregroundStyle(Ink.link).frame(minHeight: 44)
            }
            if let error { Text(error).font(.meta).foregroundStyle(Ink.danger) }
        }
        .boxed()
        .opacity(card.isOnBoard ? 1 : 0.85)
        .sensoryFeedback(.impact(weight: .light), trigger: card.isOnBoard) { was, isNow in
            was && !isNow
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(card.kind.words)
    }

    private var isFolded: Bool { isFolding && !card.isOnBoard }

    private var isHidden: Bool { card.kind == .recall && card.isOnBoard && !isRevealed }

    private var head: some View {
        HStack(spacing: 6) {
            if card.state == .new {
                Circle().fill(Ink.pink).frame(width: 9, height: 9).accessibilityHidden(true)
            }
            Text(card.kind.words).foregroundStyle(Ink.ink)
                .accessibilityValue(card.state == .new ? "New" : "")
            if let origin = card.acquisition?.origin {
                Text(origin.words).foregroundStyle(Ink.inkMuted)
            }
            Spacer(minLength: 8)
            if let outcome = card.outcome {
                Text(outcome.words).foregroundStyle(outcome.isYes ? Ink.success : Ink.inkMuted)
            } else {
                Text(age(of: card.createdAt)).foregroundStyle(Ink.inkMuted)
            }
            if card.isOnBoard, canDiscuss || canDismiss { others }
        }
        .font(.meta)
    }

    @ViewBuilder private func acquisition(_ found: Acquisition) -> some View {
        if let url = webAddress(found.url) {
            Link(destination: url) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(found.title ?? addressInWords(found.url)).font(.rowTitle)
                        .foregroundStyle(Ink.link)
                    // Whose page it is, before it is opened or accepted.
                    if found.title != nil, let host = url.host().map(bareHost) {
                        Text(host).font(.meta).foregroundStyle(Ink.inkMuted)
                    }
                }
                .multilineTextAlignment(.leading)
                .frame(minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
        } else {
            Text(found.title ?? found.url).font(.rowTitle).foregroundStyle(Ink.ink)
        }
    }

    private var lines: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(card.lines, id: \.activityId) { line in
                Beside(alignment: .firstTextBaseline) {
                    Text(heard(line.summary))
                        .strikethrough(line.undone)
                        .foregroundStyle(line.undone ? Ink.inkMuted : Ink.ink)
                    Spacer(minLength: 0)
                    if line.undone {
                        Text("Undone").foregroundStyle(Ink.inkMuted)
                    } else if card.isOnBoard,
                        let undo = card.actions.first(where: { $0.key == "undo:\(line.activityId)" })
                    {
                        Button("Undo") { act(undo) }.frame(minWidth: 44, minHeight: 44)
                            .accessibilityLabel("Undo: \(heard(line.summary))")
                    }
                }
            }
        }
        .font(.label)
    }

    private func quote(_ words: String, marked: Bool) -> some View {
        QuoteView(words: words, isMarked: marked)
    }

    /// What a contradiction or a connection quotes from each of its two sides (decision 1824).
    private var sides: [CardRef] { card.refs.filter { $0.quote?.isEmpty == false } }

    /// A quote with its source under it. A highlight's source is the item it is in.
    private func side(_ ref: CardRef) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            quote(ref.quote ?? "", marked: false)
            if let from = ref.from {
                NavigationLink(value: LibraryPlace.item(from.itemId)) {
                    SourceLabel(title: from.title, kind: String(localized: "Item"), symbol: "doc.text")
                }
            } else if ref.type != "highlight", ref.label != nil {
                link(ref)
            }
        }
    }

    /// A card about an item says in its own words what the item's highlights mean: they are quoted
    /// only where the card names no item.
    private var quotes: [CardRef] {
        guard sides.isEmpty, !card.refs.contains(where: { $0.type == "item" }) else { return [] }
        return card.refs.filter { $0.type == "highlight" && $0.label != nil }
    }

    private var links: [CardRef] {
        // What a quote names as its source is not named again.
        let named = Set(sides.map { $0.from?.itemId ?? $0.id })
        return card.refs.filter { ref in
            !named.contains(ref.id) && ref.type != "highlight" && ref.type != "acquisition" && ref.label != nil
                && (ref.type == "topic" || ref.place(in: app.library.kept) != nil)
        }
    }

    @ViewBuilder private func link(_ ref: CardRef) -> some View {
        let label = SourceLabel(title: ref.label ?? "", kind: ref.kind, symbol: ref.symbol)
        if let place = ref.place(in: app.library.kept) {
            NavigationLink(value: place) { label }
        } else if let topic = ref.label {
            // A Topic without a page: what is in it is found by its name.
            Button {
                Doorbell.shared.search(for: topic)
            } label: {
                label
            }
            .buttonStyle(.plain)
            .accessibilityHint("Looks for it in your library")
        }
    }

    private var actions: some View {
        VStack(alignment: .leading, spacing: 4) {
            if isHidden {
                Button("Show the answer") { withAnimation(.snappy) { isRevealed = true } }.buttonStyle(
                    FilledButton())
            } else {
                // Beside each other where there is room for their words.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) { decisions }
                    VStack(alignment: .leading, spacing: 10) { decisions }
                }
            }
        }
        .disabled(isBusy)
    }

    private var canDiscuss: Bool { !isInChat }
    /// A card that only tells something has one way off the board, Noted (decision 823).
    private var canDismiss: Bool { !card.actions.contains { $0.key == "noted" } }

    /// What can be done with any card: the buttons under it are for what this one asks.
    private var others: some View {
        Menu {
            if canDiscuss {
                Button("Discuss", systemImage: "bubble.left") { librarian.discuss(card) }
            }
            if canDismiss {
                Button("Dismiss", systemImage: "xmark") {
                    change { try await librarian.dismiss(card) }
                }
            }
        } label: {
            MoreSign()
        }
        .tint(.secondary)
        .inSmallLine()
        .disabled(isBusy)
    }

    private var decisions: some View {
        let own = card.actions.filter { !$0.key.hasPrefix("undo:") }
        return ForEach(own, id: \.key) { action in
            // A filled button decides something; Noted only says the card was read.
            if action == own.first, action.key != "noted" {
                Button(heard(action.label)) { act(action) }.buttonStyle(FilledButton())
            } else {
                Button(heard(action.label)) { act(action) }.buttonStyle(PaleButton())
            }
        }
    }

    private func act(_ action: CardAction) {
        change { made = try await librarian.act(on: card, action.key) }
    }

    private func change(_ how: @escaping () async throws -> Void) {
        guard !isBusy else { return }
        isBusy = true
        error = nil
        Task {
            defer { isBusy = false }
            do { try await how() } catch is CancellationError {} catch {
                self.error = error.localizedDescription
            }
        }
    }
}

/// The sign of the menu at the end of a card's or an answer's first line.
struct MoreSign: View {
    var body: some View {
        Label("More", systemImage: "ellipsis")
            .labelStyle(.iconOnly)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }
}

extension View {
    /// A finger's room, which the small line a button stands on does not grow by.
    func inSmallLine() -> some View { padding(.vertical, -14).padding(.trailing, -12) }
}

/// The way to what a card or an answer rests on. What kind of thing it is, is said by its sign, and by
/// a word to who listens (decision 1134).
struct SourceLabel: View {
    let title: String
    let kind: String
    let symbol: String
    var note: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol).imageScale(.small).foregroundStyle(Ink.inkMuted)
                .frame(minWidth: 20)
            Text(title).foregroundStyle(Ink.link).multilineTextAlignment(.leading)
            if let note { Text(note).font(.meta).foregroundStyle(Ink.inkMuted) }
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([kind, title, note].compactMap { $0 }.joined(separator: ", "))
    }
}

/// A passage in the member's own marks, cut until all of it is asked for.
struct QuoteView: View {
    let words: String
    var isMarked = false

    private static let shown = 220
    @State private var isWhole = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(isWhole || !isLong ? words : String(words.prefix(Self.shown)) + "…")
                .font(isMarked ? .prose : .quote)
                .foregroundStyle(isMarked ? Ink.markInk : Ink.inkReading)
                .padding(isMarked ? 10 : 0)
                .background(
                    isMarked ? Ink.mark.color : .clear, in: RoundedRectangle(cornerRadius: 10))
            if isLong {
                Button(isWhole ? "Show less" : "Show the whole passage") { isWhole.toggle() }
                    .buttonStyle(QuietButton())
            }
        }
        .padding(.leading, isMarked ? 0 : 14)
        .overlay(alignment: .leading) {
            if !isMarked { Ink.pink.color.frame(width: 4) }
        }
        // In a list, the line under it starts where the lines of the other rows do.
        .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
    }

    private var isLong: Bool { words.count > Self.shown }
}

extension Card {
    var isOnBoard: Bool { state == .new || state == .seen }

    /// How a card that left the board ended.
    var outcome: (words: String, isYes: Bool)? {
        if state == .dismissed { return (String(localized: "Dismissed"), false) }
        if state == .faded { return (String(localized: "Faded"), false) }
        guard state == .acted else { return nil }
        switch actedWith ?? "" {
        case "accept": return (String(localized: "Accepted"), true)
        case "decline": return (String(localized: "Declined"), false)
        case "read": return (String(localized: "Back to Reading"), true)
        case "subscribe": return (String(localized: "Subscribed"), true)
        case "add": return (String(localized: "Added to the Collection"), true)
        case "keep": return (String(localized: "Kept"), true)
        case "noted": return (String(localized: "Noted"), false)
        case "not_useful": return (String(localized: "Not useful"), false)
        case "remembered": return (String(localized: "Remembered"), true)
        case "forgot": return (String(localized: "Forgotten"), false)
        case let key where key.hasPrefix("undo:"): return (String(localized: "Undone"), false)
        default: return (String(localized: "Done (ended)", defaultValue: "Done"), false)
        }
    }
}

extension CardKind {
    /// "Source suggestion", as the web app says it.
    var words: String { kindWords(rawValue) }
}

extension AcquisitionOrigin {
    var words: String {
        switch self {
        case .periodicals: String(localized: "From Feeds")
        case .reference: String(localized: "Cited in a highlight")
        case .webSearch: String(localized: "Found on the web")
        default: ""
        }
    }
}
