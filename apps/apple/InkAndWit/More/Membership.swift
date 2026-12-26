import SwiftUI

/// The parts of Membership the app has itself; the account's own affairs are the web app's
/// (docs/accounts.md).
enum MembershipPart: String, CaseIterable, Identifiable {
    case librarian, about, publicist, notifications

    var id: Self { self }

    var words: String {
        switch self {
        case .librarian: "The Librarian"
        case .about: "About you"
        case .publicist: "The Publicist"
        case .notifications: "Notifications"
        }
    }

    var about: String {
        switch self {
        case .librarian: "What it looks for, how often it writes to you, and your notes to it."
        case .about: "What the Librarian knows about you."
        case .publicist: "What it may pitch, how often, and your notes to it."
        case .notifications: "Whether this iPhone says that the Bulletin has something new."
        }
    }

    @ViewBuilder var screen: some View {
        switch self {
        case .librarian: SettingsScreen(part: .librarian)
        case .publicist: SettingsScreen(part: .publicist)
        case .about: AboutScreen()
        case .notifications: NotificationsScreen()
        }
    }
}

/// The member's card, the settings and what the Librarian knows about them, each as last read.
@Observable
final class MembershipModel {
    private let library: Library
    private(set) var card: MembershipCard?
    private(set) var failure: Failure?

    init(library: Library) {
        self.library = library
        card = library.kept.last("card", as: MembershipCard.self)
    }

    func load() async {
        do {
            card = try await library.read("card") { try await library.api.card() }
            failure = nil
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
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

    // Not a list: a list clips a row to its section's corners, and the card has corners of its own.
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                Group {
                    if let card = model.card {
                        PrintedCard(card: card)
                    } else if let failure = model.failure {
                        FailureView(failure: failure) { await model.load() }
                    } else {
                        ProgressView("Loading…").font(.meta)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 200)
                box {
                    ForEach(MembershipPart.allCases) { part in
                        if part != MembershipPart.allCases.first { line }
                        NavigationLink(value: MorePlace.part(part)) { row(part) }
                    }
                }
                VStack(alignment: .leading, spacing: 8) {
                    Text("In the web app").font(.meta).foregroundStyle(Ink.inkMuted)
                        .accessibilityAddTraits(.isHeader)
                        .padding(.leading, 16)
                    box {
                        ForEach(Self.onTheWeb, id: \.0) { id, words in
                            if id != Self.onTheWeb.first?.0 { line }
                            Link(destination: Self.address(id)) {
                                Label(words, systemImage: "safari")
                                    .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                                    .contentShape(Rectangle())
                            }
                        }
                    }
                }
            }
            .padding(Theme.margin)
        }
        .font(.label)
        .foregroundStyle(Ink.ink)
        .background(Ink.paper.color.ignoresSafeArea())
        .navigationTitle("Membership")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.load() }
        .task { await model.load() }
    }

    private func row(_ part: MembershipPart) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(part.words).font(.rowTitle).foregroundStyle(Ink.ink)
                Text(part.about).font(.meta).foregroundStyle(Ink.inkMuted)
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.meta).foregroundStyle(Ink.inkMuted)
                .accessibilityHidden(true)
        }
        .padding(.vertical, 12)
        .contentShape(Rectangle())
    }

    private var line: some View { Ink.hairline.color.frame(height: 1) }

    private func box<Rows: View>(@ViewBuilder _ rows: () -> Rows) -> some View {
        VStack(alignment: .leading, spacing: 0) { rows() }
            .padding(.horizontal, 16)
            .background(Ink.paperRaised, in: RoundedRectangle(cornerRadius: 26))
    }

    static func address(_ part: String) -> URL {
        AppEnvironment.web.appending(path: "membership")
            .appending(queryItems: [URLQueryItem(name: "section", value: part)])
    }
}

/// The membership card, as it is printed: whose it is, their number and what their library holds.
private struct PrintedCard: View {
    let card: MembershipCard

    private var since: Date { Date(timeIntervalSince1970: card.memberSince / 1000) }
    private var number: String {
        "2\(Calendar.current.component(.year, from: since))\(String(format: "%05d", card.memberNumber))"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Ink & Wit").font(.heading)
            VStack(alignment: .leading, spacing: 2) {
                Text(card.name).font(.display(26, .extraBold, relativeTo: .title))
                Text("Member since \(since.formatted(.dateTime.month(.wide).year()))").font(.meta)
            }
            ViewThatFits {
                HStack(alignment: .top, spacing: 24) { figures }
                VStack(alignment: .leading, spacing: 8) { figures }
            }
            Text(number).font(.meta).monospacedDigit()
                .accessibilityLabel("Member number \(card.memberNumber)")
        }
        .foregroundStyle(Ink.ink)
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .risoCard(focal: true)
        // Room for the offset.
        .padding(.trailing, 5)
        .padding(.bottom, 5)
    }

    @ViewBuilder private var figures: some View {
        figure(card.items, "items")
        figure(card.highlights, "highlights")
        figure(card.pages, "pages")
    }

    private func figure(_ count: Int, _ words: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(count.formatted()).font(.heading)
            Text(words).font(.meta)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: The Librarian's and the Publicist's settings

/// The settings as they are on the screen. Saving sends what was changed and nothing else, so what
/// another device set meanwhile stays.
@Observable
final class SettingsModel {
    struct Form: Equatable {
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
            interests: settings.interests.joined(separator: "\n"),
            exclusions: settings.exclusions.joined(separator: "\n"),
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
            .font(.label)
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
                    Button(model.isSaving ? "Saving…" : "Save") {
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
                .font(.meta)
        }
        field("Interests, one per line", $model.form.interests)
        field(
            "Exclusions, one per line", $model.form.exclusions,
            help: "Subjects, sites or authors never to suggest.")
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
            Text("What it may pitch").font(.meta)
        }
        Section {
            Stepper(
                "Most pitches a week: \(model.form.pitches)", value: $model.form.pitches, in: 0...10)
        } footer: {
            Text(
                "Pitches follow how much you read and highlight: none in a quiet week, up to this number in a busy one."
            )
            .font(.meta)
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

    private func field(_ name: String, _ words: Binding<String>, help: String? = nil) -> some View {
        Section {
            TextField(name, text: words, prompt: Text("Nothing yet"), axis: .vertical)
                .font(.prose)
                .lineLimit(3...12)
        } header: {
            Text(name).font(.meta)
        } footer: {
            if let help { Text(help).font(.meta) }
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
                Text(
                    "Facts, events and tasks you mentioned in Chat or a comment, or wrote here. The Librarian reads the current ones when it answers you."
                )
                .font(.label)
                .foregroundStyle(Ink.inkMuted)
                .paperRow()
                .listRowSeparator(.hidden)
                if memories.isEmpty {
                    Text("Nothing kept yet.").font(.label).foregroundStyle(Ink.ink).paperRow()
                }
                ForEach(memories) { row($0) }
                Link(destination: MembershipPage.address("about-you")) {
                    Label("Your interest profile is in the web app", systemImage: "safari")
                }
                .font(.label)
                .foregroundStyle(Ink.ink)
                .paperRow()
            }
            .listStyle(.plain)
            .onPaper()
            .refreshable { await model.load() }
        }
        .navigationTitle("About you")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Tell the Librarian", systemImage: "plus") { written = .new }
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

    private func row(_ memory: OwnerMemory) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(memory.spoken).font(.rowTitle).foregroundStyle(Ink.ink)
            Text(memory.meta()).font(.meta).foregroundStyle(Ink.inkMuted)
            HStack(spacing: 20) {
                if memory.kind == .task, memory.state != .superseded {
                    let isDone = memory.state == .done
                    Button(isDone ? "Not done" : "Done") {
                        act { try await $0.mark(memory.id, isDone ? .current : .done) }
                    }
                }
                if memory.state != .superseded {
                    Button("Correct") { written = .correct(memory) }
                }
                Button("Forget") { act { try await $0.forget(memory.id) } }
            }
            .buttonStyle(QuietButton())
        }
        .paperRow()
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
            .font(.label)
            .foregroundStyle(Ink.ink)
            .tint(Ink.action.color)
            .onPaper()
            .navigationTitle(memory == nil ? "Tell the Librarian" : "Correct")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isKeeping ? "Saving…" : "Save") { save() }
                        .disabled(isKeeping || words.trimmed.count < 3)
                }
            }
        }
        .presentationDetents([.medium, .large])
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
