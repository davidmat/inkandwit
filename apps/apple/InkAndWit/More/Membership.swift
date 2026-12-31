import SwiftUI

/// The parts of Membership the app has itself; the account's own affairs are the web app's
/// (docs/accounts.md).
enum MembershipPart: String, CaseIterable, Identifiable {
    case librarian, about, publicist, notifications, ai

    var id: Self { self }

    var words: String {
        switch self {
        case .librarian: "The Librarian"
        case .about: "About you"
        case .publicist: "The Publicist"
        case .notifications: "Notifications"
        case .ai: "AI and your library"
        }
    }

    var about: String {
        switch self {
        case .librarian: "What it looks for, how often it writes to you, and your notes to it."
        case .about: "What the Librarian knows about you."
        case .publicist: "What it may pitch, how often, and your notes to it."
        case .notifications: "Whether this iPhone says that the Bulletin has something new."
        case .ai: "Which companies get what, and taking your permission back."
        }
    }

    @ViewBuilder var screen: some View {
        switch self {
        case .librarian: SettingsScreen(part: .librarian)
        case .publicist: SettingsScreen(part: .publicist)
        case .about: AboutScreen()
        case .notifications: NotificationsScreen()
        case .ai: PermissionScreen()
        }
    }
}

/// The member's card, the settings and what the Librarian knows about them, each as last read.
@Observable
final class MembershipModel {
    private let library: Library
    private(set) var card: MembershipCard?
    private(set) var failure: Failure?
    /// Whether the API can send the app notifications: until it can, they are not offered.
    private(set) var hasNotifications: Bool

    init(library: Library) {
        self.library = library
        card = library.kept.last("card", as: MembershipCard.self)
        hasNotifications = library.kept.last("push-key", as: PushKey.self)?.apps == true
    }

    func load() async {
        do {
            card = try await library.read("card") { try await library.api.card() }
            failure = nil
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
        if let key = try? await library.read("push-key", { try await library.api.pushKey() }) {
            hasNotifications = key.apps
        }
    }

    var parts: [MembershipPart] {
        MembershipPart.allCases.filter { $0 != .notifications || hasNotifications }
    }
}

struct MembershipScreen: View {
    @Environment(AppModel.self) private var app

    var body: some View { MembershipPage(library: app.library) }
}

private struct MembershipPage: View {
    @State private var model: MembershipModel

    init(library: Library) { _model = State(wrappedValue: MembershipModel(library: library)) }

    /// What the web app has the member do itself, by its name there.
    private static let onTheWeb = [
        ("account", "Your e-mail address and ways to sign in"),
        ("data", "Your data"),
        ("invitations", "Invitations"),
        ("connections", "Extension and assistants"),
        ("runs", "The Librarian's runs"),
    ]

    var body: some View {
        List {
            Section {
            } header: {
                // Not a row: a list clips one to its section's corners, and the card has its own.
                Group {
                    if let card = model.card {
                        HoloCard(card: card).cardRoom()
                    } else if let failure = model.failure {
                        FailureView(failure: failure) { await model.load() }
                    } else {
                        ProgressView("Loading…")
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 200)
                .listRowInsets(EdgeInsets())
            }
            Section {
                ForEach(model.parts) { part in
                    NavigationLink(value: MorePlace.part(part)) { row(part) }
                }
            }
            .raisedRows()
            Section(named: "Your account") {
                Link(destination: Self.address("account")) {
                    Label("Delete your account", systemImage: "trash")
                }
            }
            .raisedRows()
            Section(named: "In the web app") {
                ForEach(Self.onTheWeb, id: \.0) { id, words in
                    Link(destination: Self.address(id)) { Label(words, systemImage: "safari") }
                }
            }
            .raisedRows()
            Section(named: "About Ink & Wit") {
                ForEach(SitePage.allCases) { page in
                    Link(destination: page.address) { Label(page.words, systemImage: "safari") }
                }
            }
            .raisedRows()
        }
        .foregroundStyle(Ink.ink)
        .onPaper()
        .navigationTitle("Membership")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.load() }
        .task { await model.load() }
    }

    private func row(_ part: MembershipPart) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(part.words).font(.rowTitle).foregroundStyle(Ink.ink)
            Text(part.about).font(.meta).foregroundStyle(Ink.inkMuted)
        }
    }

    static func address(_ part: String) -> URL {
        AppEnvironment.web.appending(path: "membership")
            .appending(queryItems: [URLQueryItem(name: "section", value: part)])
    }
}

// MARK: The Librarian's and the Publicist's settings

/// The settings as they are on the screen. Saving sends what was changed and nothing else, so what
/// another device set meanwhile stays.
@Observable
final class SettingsModel {
    struct Form: Equatable {
        /// A line for each, and what is being typed after the last of them (`LineRows`).
        var interests = ""
        var exclusions = ""
        var boldness = Boldness.balanced
        var frequency = "daily"
        var recall = true
        var notes = ""
        var formats: [PitchFormat] = []
        var pitches = 0
        var publicistNotes = ""
    }

    private let library: Library
    var form = Form()
    private(set) var saved: Form?
    private(set) var failure: Failure?
    private(set) var isSaving = false
    /// Why the last save did not work.
    private(set) var refusal: String?

    init(library: Library) {
        self.library = library
        if let last = library.kept.last("membership", as: Membership.self) { show(last) }
    }

    var isRead: Bool? { saved == nil ? nil : true }
    var isChanged: Bool { saved != nil && form != saved }

    func load() async {
        do {
            let found = try await library.read("membership") { try await library.api.membership() }
            failure = nil
            if !isChanged { show(found) }
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
    }

    private func show(_ membership: Membership) {
        let settings = membership.settings
        form = Form(
            interests: LineRows.text(settings.interests),
            exclusions: LineRows.text(settings.exclusions),
            boldness: settings.boldness, frequency: settings.bulletinFrequency,
            recall: settings.recall, notes: membership.notes,
            formats: settings.publicist.formats, pitches: settings.publicist.pitchesPerWeek,
            publicistNotes: settings.publicist.notes)
        saved = form
    }

    func undo() {
        if let saved { form = saved }
        refusal = nil
    }

    /// What was changed since it was read.
    var change: MembershipChange {
        guard let saved else { return MembershipChange() }
        func new<Value: Equatable>(_ value: KeyPath<Form, Value>) -> Value? {
            form[keyPath: value] == saved[keyPath: value] ? nil : form[keyPath: value]
        }
        var change = MembershipChange(notes: new(\.notes))
        let publicist = MembershipChange.Publicist(
            formats: new(\.formats), pitchesPerWeek: new(\.pitches), notes: new(\.publicistNotes))
        let settings = MembershipChange.Settings(
            interests: new(\.interests).map(Self.lines),
            exclusions: new(\.exclusions).map(Self.lines), boldness: new(\.boldness),
            bulletinFrequency: new(\.frequency), recall: new(\.recall),
            publicist: publicist == .init() ? nil : publicist)
        if settings != .init() { change.settings = settings }
        return change
    }

    private static func lines(_ text: String) -> [String] {
        text.split(whereSeparator: \.isNewline).map { String($0).trimmed }.filter { !$0.isEmpty }
    }

    func save() async -> Bool {
        guard isChanged, !isSaving else { return false }
        isSaving = true
        refusal = nil
        defer { isSaving = false }
        let sent = form
        do {
            let asked = self.change
            let found = try await library.read("membership") { try await library.api.change(asked) }
            if form == sent { show(found) } else { saved = sent }
            return true
        } catch let failure as Failure {
            refusal = "Not saved: \(failure.words)"
        } catch {}
        return false
    }
}

private struct SettingsScreen: View {
    let part: MembershipPart
    @Environment(AppModel.self) private var app

    var body: some View { SettingsPage(part: part, library: app.library) }
}

private struct SettingsPage: View {
    let part: MembershipPart
    @Environment(AppModel.self) private var app
    @State private var model: SettingsModel

    init(part: MembershipPart, library: Library) {
        self.part = part
        _model = State(wrappedValue: SettingsModel(library: library))
    }

    var body: some View {
        Loaded(thing: model.isRead, failure: model.failure, load: model.load) { _ in
            Form {
                Group {
                    if let refusal = model.refusal {
                        Text(refusal).foregroundStyle(Ink.danger)
                    }
                    if part == .librarian { librarian } else { publicist }
                }
                .raisedRows()
            }
            .foregroundStyle(Ink.ink)
            .tint(Ink.action.color)
            .onPaper()
            .disabled(model.isSaving)
        }
        .navigationTitle(part.words)
        .navigationBarTitleDisplayMode(.inline)
        // What was changed is saved or given up on purpose, never lost with a way back.
        .navigationBarBackButtonHidden(model.isChanged)
        .interactiveDismissDisabled(model.isChanged)
        .toolbar {
            if model.isChanged {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { model.undo() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    SaveButton(isSaving: model.isSaving) {
                        Task { if await model.save() { app.notice = Notice(words: "Saved.") } }
                    }
                    .disabled(model.isSaving)
                }
            }
        }
        .task { await model.load() }
    }

    @ViewBuilder private var librarian: some View {
        @Bindable var model = model
        Section {
            Picker("How bold it may be", selection: $model.form.boldness) {
                Text("Cautious").tag(Boldness.cautious)
                Text("Balanced").tag(Boldness.balanced)
                Text("Bold").tag(Boldness.bold)
            }
            Picker("Bulletin", selection: $model.form.frequency) {
                Text("Daily").tag("daily")
                Text("Weekly").tag("weekly")
            }
            Toggle(isOn: $model.form.recall) {
                Text("Recall cards")
                Text("Up to two questions a day on what you highlighted.").font(.meta)
            }
        } footer: {
            Text("The Librarian reads these on every run, and follows a change from its next one.")
                .groupWords()
        }
        LineRows(name: "Interests", asked: "Add an interest", text: $model.form.interests)
        LineRows(
            name: "Never suggest", asked: "Add a subject, a site or an author",
            text: $model.form.exclusions)
        field("Notes to the Librarian", $model.form.notes)
    }

    @ViewBuilder private var publicist: some View {
        @Bindable var model = model
        Section {
            ForEach(PitchFormat.all, id: \.self) { format in
                Toggle(format.words, isOn: allows(format))
                    // It pitches in one of them at least; pitching stops with the number below.
                    .disabled(model.form.formats == [format])
            }
        } header: {
            GroupName("What it may pitch")
        }
        Section {
            Stepper(
                "Most pitches a week: \(model.form.pitches)", value: $model.form.pitches, in: 0...10)
        } footer: {
            Text(
                "Pitches follow how much you read and highlight: none in a quiet week, up to this number in a busy one."
            )
            .groupWords()
        }
        field("Notes to the Publicist", $model.form.publicistNotes)
    }

    private func allows(_ format: PitchFormat) -> Binding<Bool> {
        Binding {
            model.form.formats.contains(format)
        } set: { isAllowed in
            var formats = model.form.formats.filter { $0 != format }
            if isAllowed { formats.append(format) }
            // In one order, so a switch turned off and on again is no change.
            let order = model.saved?.formats ?? []
            model.form.formats =
                order.filter(formats.contains) + formats.filter { !order.contains($0) }
        }
    }

    private func field(_ name: String, _ words: Binding<String>) -> some View {
        Section(named: name) {
            TextField(name, text: words, prompt: Text("Nothing yet"), axis: .vertical)
                .font(.prose)
                .lineLimit(3...12)
        }
    }
}

/// Words of the member's, a row for each, with a field under them for one more. A row is swiped away.
struct LineRows: View {
    let name: String
    let asked: String
    /// Every row ends its line, and what is being typed comes after the last of them. So a word that
    /// was typed and not yet entered is saved with the rest.
    @Binding var text: String
    @FocusState private var isTyping: Bool

    static func text(_ rows: [String]) -> String { rows.map { $0 + "\n" }.joined() }

    static func rows(_ text: String) -> [String] {
        text.components(separatedBy: "\n").dropLast().map { $0 }
    }

    static func typed(_ text: String) -> String { text.components(separatedBy: "\n").last ?? "" }

    var body: some View {
        Section(named: name) {
            ForEach(Array(Self.rows(text).enumerated()), id: \.offset) { _, row in Text(row) }
                .onDelete { gone in
                    var rows = Self.rows(text)
                    rows.remove(atOffsets: gone)
                    text = Self.text(rows) + Self.typed(text)
                }
            TextField(
                asked,
                text: Binding(
                    get: { Self.typed(text) },
                    set: {
                        text = Self.text(Self.rows(text)) + $0.replacing("\n", with: " ")
                    })
            )
            .focused($isTyping)
            .submitLabel(.done)
            .onSubmit {
                let typed = Self.typed(text).trimmed
                guard !typed.isEmpty else { return }
                text = Self.text(Self.rows(text) + [typed])
                isTyping = true
            }
        }
    }
}

// MARK: About you

/// What the Librarian knows about the member (decision 325).
@Observable
final class AboutModel {
    private let library: Library
    private(set) var memories: [OwnerMemory]?
    private(set) var failure: Failure?

    init(library: Library) {
        self.library = library
        memories = library.kept.last("memories", as: OwnerMemoryList.self)?.memories
    }

    func load() async {
        do {
            memories = try await library.read("memories") {
                try await library.api.memories()
            }.memories
            failure = nil
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
    }

    /// Makes a change and reads them again.
    func change(_ change: (API) async throws -> Void) async throws {
        try await change(library.api)
        await load()
    }
}

private struct AboutScreen: View {
    @Environment(AppModel.self) private var app

    var body: some View { AboutPage(library: app.library) }
}

private struct AboutPage: View {
    @Environment(AppModel.self) private var app
    @State private var model: AboutModel
    @State private var written: Written?

    /// What the sheet is about: a new one, or one to correct.
    private enum Written: Identifiable {
        case new
        case correct(OwnerMemory)
        var id: String {
            if case .correct(let memory) = self { return memory.id }
            return ""
        }
        var memory: OwnerMemory? {
            if case .correct(let memory) = self { return memory }
            return nil
        }
    }

    init(library: Library) { _model = State(wrappedValue: AboutModel(library: library)) }

    var body: some View {
        Loaded(thing: model.memories, failure: model.failure, load: model.load) { memories in
            List {
                Section {
                    if memories.isEmpty {
                        Text("Nothing kept yet.").foregroundStyle(Ink.inkMuted)
                    }
                    ForEach(memories) { row($0) }
                } footer: {
                    Text(
                        "Facts, events and tasks you mentioned in Chat or a comment, or wrote here. The Librarian reads the current ones when it answers you."
                    )
                    .groupWords()
                }
                .raisedRows()
                Section {
                    Link(destination: MembershipPage.address("about-you")) {
                        Label("Your interest profile is in the web app", systemImage: "safari")
                    }
                    .foregroundStyle(Ink.ink)
                }
                .raisedRows()
            }
            .onPaper()
            .refreshable { await model.load() }
        }
        .navigationTitle("About you")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Tell the Librarian", systemImage: "plus") { written = .new }
                    .barSign()
            }
        }
        .sheet(item: $written) { written in
            MemorySheet(memory: written.memory) { kind, body, day in
                try await model.change { api in
                    if let memory = written.memory {
                        try await api.correct(memory.id, body, on: day)
                    } else {
                        try await api.remember(kind, body, on: day)
                    }
                }
            }
        }
        .task { await model.load() }
    }

    /// A press corrects it; done and forgotten are swipes, and all three are in its menu.
    private func row(_ memory: OwnerMemory) -> some View {
        Button {
            written = .correct(memory)
        } label: {
            VStack(alignment: .leading, spacing: 5) {
                Text(memory.spoken).foregroundStyle(Ink.ink)
                Text(memory.meta()).font(.meta).foregroundStyle(Ink.inkMuted)
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        }
        // One that was replaced can only be forgotten.
        .disabled(memory.state == .superseded)
        .swipeActions(edge: .leading) { done(memory).tint(Ink.action.color) }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) { forget(memory) }
        .contextMenu {
            done(memory)
            if memory.state != .superseded {
                Button("Correct", systemImage: "pencil") { written = .correct(memory) }
            }
            forget(memory)
        }
    }

    @ViewBuilder private func done(_ memory: OwnerMemory) -> some View {
        if memory.kind == .task, memory.state != .superseded {
            let isDone = memory.state == .done
            Button(
                isDone ? "Not done" : "Done",
                systemImage: isDone ? "arrow.uturn.backward" : "checkmark"
            ) {
                act { try await $0.mark(memory.id, isDone ? .current : .done) }
            }
        }
    }

    private func forget(_ memory: OwnerMemory) -> some View {
        Button("Forget", systemImage: "trash", role: .destructive) {
            act { try await $0.forget(memory.id) }
        }
    }

    private func act(_ change: @escaping (API) async throws -> Void) {
        Task {
            do { try await model.change(change) } catch { app.say(error) }
        }
    }
}

extension OwnerMemoryKind {
    static let all: [OwnerMemoryKind] = [.fact, .event, .task]
    var words: String { rawValue.capitalized }
}

extension OwnerMemory {
    /// To the member themselves: the Librarian's own words name them "the owner".
    var spoken: String {
        body.replacing(/^The owner is\b/, with: "You are")
            .replacing(/^The owner was\b/, with: "You were")
            .replacing(/^The owner has\b/, with: "You have")
            .replacing(/\bThe owner's\b/, with: "Your")
            .replacing(/\bthe owner's\b/, with: "your")
    }

    /// Its kind, its day, and the words it was kept from.
    func meta(today: String = Date.now.formatted(.iso8601.year().month().day())) -> String {
        let state: String? =
            switch self.state {
            case .done: "Done"
            case .superseded: "Replaced"
            default: nil
            }
        var when = onDate.map(Self.words)
        if kind == .task, let day = onDate, let words = when {
            when = self.state == .current && day < today ? "Overdue since \(words)" : "Due \(words)"
        }
        return [kind.words, state, when, quote.map { "You said “\($0)”" }]
            .compactMap { $0 }.joined(separator: " · ")
    }

    private static func words(_ day: String) -> String {
        date(day)?.formatted(date: .abbreviated, time: .omitted) ?? day
    }

    /// The day itself, wherever the phone is.
    static func date(_ day: String) -> Date? {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return Calendar.current.date(
            from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12))
    }

    static func day(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}

/// Tells the Librarian something about the member, or corrects what it knows.
private struct MemorySheet: View {
    let memory: OwnerMemory?
    let keep: (OwnerMemoryKind, String, String?) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var kind: OwnerMemoryKind
    @State private var words: String
    @State private var hasDay: Bool
    @State private var day: Date
    @State private var isKeeping = false
    @State private var error: String?

    init(
        memory: OwnerMemory?, keep: @escaping (OwnerMemoryKind, String, String?) async throws -> Void
    ) {
        self.memory = memory
        self.keep = keep
        let day = memory?.onDate.flatMap(OwnerMemory.date)
        _kind = State(wrappedValue: memory?.kind ?? .fact)
        _words = State(wrappedValue: memory?.body ?? "")
        _hasDay = State(wrappedValue: day != nil)
        _day = State(wrappedValue: day ?? .now)
    }

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    if memory == nil {
                        Picker("Kind", selection: $kind) {
                            ForEach(OwnerMemoryKind.all, id: \.self) { Text($0.words).tag($0) }
                        }
                        .pickerStyle(.segmented)
                    }
                    TextField("What the Librarian should know", text: $words, axis: .vertical)
                        .font(.prose)
                        .lineLimit(3...8)
                    if kind != .fact {
                        Toggle(kind == .task ? "Due on a day" : "On a day", isOn: $hasDay)
                        if hasDay {
                            DatePicker("Day", selection: $day, displayedComponents: .date)
                        }
                    }
                    if let error { Text(error).foregroundStyle(Ink.danger) }
                }
                .raisedRows()
            }
            .foregroundStyle(Ink.ink)
            .tint(Ink.action.color)
            .onPaper()
            .navigationTitle(memory == nil ? "Tell the Librarian" : "Correct")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", role: .close) { dismiss() }.barSign()
                }
                ToolbarItem(placement: .confirmationAction) {
                    SaveButton(isSaving: isKeeping) { save() }
                        .disabled(isKeeping || words.trimmed.count < 3)
                }
            }
        }
        .partSheet()
        .interactiveDismissDisabled(words != memory?.body ?? "")
    }

    private func save() {
        isKeeping = true
        error = nil
        let day = kind != .fact && hasDay ? OwnerMemory.day(self.day) : nil
        Task {
            defer { isKeeping = false }
            do {
                try await keep(kind, String(words.trimmed.prefix(500)), day)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
