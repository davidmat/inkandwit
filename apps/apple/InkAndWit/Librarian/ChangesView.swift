import SwiftUI

/// What the Librarian, the Publicist and the member's assistants changed, newest first, each change
/// with its reason and its Undo (decision 1450).
struct ChangesScreen: View {
    /// The change a card pointed to.
    var at: String?
    @Environment(AppModel.self) private var app

    var body: some View { Changes(at: at, library: app.library) }
}

private struct Changes: View {
    let at: String?

    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    @State private var model: ChangesModel
    /// The rows of several changes that are open.
    @State private var open: Set<String> = []
    /// The change that was asked for, for a moment once it is found.
    @State private var found: String?
    @State private var isLookedFor = false

    init(at: String?, library: Library) {
        self.at = at
        _model = State(wrappedValue: ChangesModel(library: library))
    }

    var body: some View {
        ScrollViewReader { place in
            List {
                let days = changeDays(model.changes ?? [])
                ForEach(days) { day in
                    Section(named: dayWords(day.id.timeIntervalSince1970 * 1000)) {
                        ForEach(day.groups) { group in
                            if group.isFold {
                                fold(group)
                            } else {
                                ForEach(group.changes) { row($0) }
                            }
                        }
                    }
                }
                rest
            }
            .readableRows()
            .onPaper()
            .overlay { state }
            .refreshable { await model.load() }
            .task(id: phase) {
                guard phase == .active else { return }
                await model.load()
                await look(place)
            }
        }
        .navigationTitle("Changes")
        .navigationSubtitle(model.chosen)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { filter } }
    }

    // MARK: Rows

    @ViewBuilder private func row(_ change: Activity, isFolded: Bool = false) -> some View {
        Group {
            if let place = change.place(in: app.library.kept) {
                NavigationLink(value: place) { ChangeRow(change: change, isFolded: isFolded) }
            } else {
                ChangeRow(change: change, isFolded: isFolded)
            }
        }
        .id(change.id)
        .disabled(model.undoing.contains(change.id))
        .listRowBackground((found == change.id ? Ink.mark : Ink.paperRaised).color)
        .swipeActions(allowsFullSwipe: false) {
            if change.canBeUndone { undoButton(change).tint(Ink.action.color) }
        }
        .contextMenu { if change.canBeUndone { undoButton(change) } }
    }

    private func undoButton(_ change: Activity) -> some View {
        Button("Undo", systemImage: "arrow.uturn.backward") { undo(change) }
    }

    /// A morning of upkeep of one page is one row, which opens into each change.
    private func fold(_ group: ChangeGroup) -> some View {
        DisclosureGroup(
            isExpanded: Binding(
                get: { open.contains(group.id) },
                set: { isOpen in
                    if isOpen { open.insert(group.id) } else { open.remove(group.id) }
                })
        ) {
            ForEach(group.changes) { row($0, isFolded: true) }
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(group.words)
                Text(said(group)).font(.meta).foregroundStyle(Ink.inkMuted)
            }
            .foregroundStyle(group.changes.allSatisfy { $0.undoneAt != nil } ? Ink.inkMuted : Ink.ink)
            .accessibilityElement(children: .combine)
        }
        .raisedRows()
    }

    /// "10 times, 03:40 to 09:02 · Librarian"
    private func said(_ group: ChangeGroup) -> String {
        let actors = Set(group.changes.map(\.actor))
        let times = [group.changes.last, group.changes.first].compactMap { $0 }
            .map { timeOfDay($0.createdAt) }
        let count = group.changes.count
        let when =
            times.count == 2
            ? String(localized: "\(count) times, \(times[0]) to \(times[1])")
            : String(localized: "\(count) times")
        let who = actors.count == 1 ? actors.first ?? "" : String(localized: "\(actors.count) roles")
        return "\(when) · \(who)"
    }

    @ViewBuilder private var rest: some View {
        Group {
            if model.hasMore {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .id("\(model.changes?.count ?? 0) \(model.turn)")
                    .task { await model.more() }
            } else if model.isCutShort {
                Button("Load earlier changes") { model.again() }
                    .buttonStyle(QuietButton())
                    .frame(maxWidth: .infinity)
            }
        }
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }

    // MARK: One place, one role

    private var filter: some View {
        Menu {
            Picker("Changes to", selection: choice(\.place) { await model.show($0, by: model.role) }) {
                Text("Everything").tag(ChangedPlace?.none)
                ForEach(ChangedPlace.allCases) { Text($0.words).tag(Optional($0)) }
            }
            .pickerStyle(.inline)
            Picker("Made by", selection: choice(\.role) { await model.show(model.place, by: $0) }) {
                Text("By everyone").tag(ActivityRole?.none)
                ForEach(ActivityRole.all, id: \.self) {
                    Text($0.by.firstLarge).tag(Optional($0))
                }
            }
            .pickerStyle(.inline)
        } label: {
            Label(
                "Choose which changes",
                systemImage: model.isFiltered
                    ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease")
        }
        .barSign()
    }

    private func choice<Value>(
        _ path: KeyPath<ChangesModel, Value>, _ choose: @escaping (Value) async -> Void
    ) -> Binding<Value> {
        Binding(get: { model[keyPath: path] }, set: { value in Task { await choose(value) } })
    }

    // MARK: What is done

    private func undo(_ change: Activity) {
        Task {
            do {
                try await model.undo(change)
                app.notice = Notice(words: String(localized: "Undone: \(heard(change.summary))"))
            } catch { app.say(error) }
        }
    }

    /// Brings the change a card pointed to into sight, once.
    private func look(_ place: ScrollViewProxy) async {
        guard let at, !isLookedFor, model.changes != nil else { return }
        isLookedFor = true
        guard await model.find(at) else {
            if model.failure == nil {
                app.notice = Notice(
                    words: String(localized: "That change is no longer in the log."), kind: .failed)
            }
            return
        }
        let groups = changeDays(model.changes ?? []).flatMap(\.groups)
        if let group = groups.first(where: { $0.changes.contains { $0.id == at } }), group.isFold {
            open.insert(group.id)
        }
        found = at
        // Its row is in the list only once the list was drawn with it.
        try? await Task.sleep(for: .milliseconds(300))
        withAnimation { place.scrollTo(at, anchor: .center) }
        // Long enough to be seen, and then a row as the others are.
        try? await Task.sleep(for: .seconds(2.5))
        withAnimation { found = nil }
    }

    @ViewBuilder private var state: some View {
        if model.changes?.isEmpty == true {
            if model.isFiltered {
                NothingHere(
                    title: String(localized: "No changes like that"), symbol: "checklist",
                    words: String(localized: "The button above shows everything again."))
            } else {
                NothingHere(
                    title: String(localized: "Nothing changed yet"), symbol: "checklist",
                    words:
                        String(
                            localized:
                                "Everything the Librarian, the Publicist and your assistants change is listed here with the reason, and can be undone."
                        )
                )
            }
        } else if model.changes == nil {
            if let failure = model.failure {
                FailureView(failure: failure) { await model.load() }
            } else {
                ProgressView("Loading…")
            }
        }
    }
}

/// What was done, why, and by whom.
private struct ChangeRow: View {
    let change: Activity
    /// Under a row that says already what was done.
    let isFolded: Bool

    private var isUndone: Bool { change.undoneAt != nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(heard(change.summary))
                .font(isFolded ? .label : .body)
                .strikethrough(isUndone)
                .foregroundStyle(isUndone ? Ink.inkMuted : Ink.ink)
            Text(heard(change.reason)).font(.label)
                .foregroundStyle(isUndone ? Ink.inkMuted : Ink.inkReading)
            Text(
                [isUndone ? String(localized: "Undone") : nil, timeOfDay(change.createdAt), change.actor]
                    .compactMap { $0 }.joined(separator: " · ")
            )
            .font(.meta).foregroundStyle(Ink.inkMuted)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The time of day, as the phone says it.
private func timeOfDay(_ time: Double) -> String {
    Date(timeIntervalSince1970: time / 1000).formatted(date: .omitted, time: .shortened)
}
