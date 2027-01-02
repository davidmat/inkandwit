import SwiftUI

/// The Writing desk: the Publicist's pitches, which the Librarian checked, and the member's drafts.
@Observable
final class DeskModel {
    private let library: Library
    private(set) var pitches: [Pitch]?
    private(set) var drafts: [Draft]?
    private(set) var failure: Failure?
    /// The pitch a starter draft is written for.
    private(set) var writing: String?

    init(library: Library) {
        self.library = library
        pitches = library.kept.last("pitches", as: PitchList.self)?.pitches
        drafts = library.kept.drafts
    }

    var isRead: Bool? { pitches != nil && drafts != nil ? true : nil }
    var open: [Pitch] { pitches?.filter { $0.state == .ready } ?? [] }

    /// The drafts as the phone has them, with what was written here a moment ago.
    func read() { drafts = library.kept.drafts ?? drafts }

    func load() async {
        // Each by itself: pitches that could not be read keep no draft from being there.
        var failed: Failure?
        do {
            let found = try await library.readDrafts()
            // Before the library was read for the first time it keeps nothing.
            drafts = library.kept.drafts ?? found
        } catch { failed = error as? Failure ?? failed }
        do {
            let found = try await library.read("pitches") { try await library.api.pitches() }
            pitches = found.pitches
        } catch { failed = error as? Failure ?? failed }
        failure = failed
    }

    func dismiss(_ pitch: Pitch) async throws {
        put(try await library.api.dismiss(pitch: pitch.id))
    }

    /// Asks the Publicist for a starter draft. One that was written while the connection was gone
    /// is the answer the next time.
    func write(_ pitch: Pitch) async throws -> Draft {
        writing = pitch.id
        defer { writing = nil }
        let draft = try await library.draft { try await library.api.starterDraft(of: pitch.id) }
        read()
        return draft
    }

    func remove(_ draft: Draft) async throws {
        try await library.remove(draft)
        read()
    }

    func start(_ title: String, _ format: PitchFormat) async throws -> Draft {
        let draft = try await library.draft { try await library.api.startDraft(title, format) }
        read()
        return draft
    }

    private func put(_ pitch: Pitch) {
        guard let at = pitches?.firstIndex(where: { $0.id == pitch.id }) else { return }
        pitches?[at] = pitch
        guard library.me != nil else { return }
        try? library.kept.keep(PitchList(pitches: pitches ?? []), as: "pitches")
    }
}

struct DeskScreen: View {
    @Environment(AppModel.self) private var app

    var body: some View { DeskPage(library: app.library) }
}

private struct DeskPage: View {
    @Environment(AppModel.self) private var app
    @State private var model: DeskModel
    @State private var isStarting = false
    /// The draft that was just made.
    @State private var made: MorePlace?
    /// The draft the member is asked about before it is deleted.
    @State private var asked: Draft?

    init(library: Library) { _model = State(wrappedValue: DeskModel(library: library)) }

    var body: some View {
        Loaded(thing: model.isRead, failure: model.failure, load: model.load) { _ in
            List {
                Group {
                    if model.open.isEmpty {
                        Section(named: String(localized: "Pitches")) {
                            Text(
                                "No pitches right now. The Publicist pitches from what you have been reading and highlighting; nothing is ever posted for you."
                            )
                            .foregroundStyle(Ink.inkMuted)
                        }
                    }
                    ForEach(model.open) { pitch in
                        Section {
                            PitchRows(
                                pitch: pitch, isWriting: model.writing == pitch.id,
                                isBusy: model.writing != nil,
                                write: { act { made = .draft(try await model.write(pitch).id) } },
                                dismiss: { act { try await model.dismiss(pitch) } })
                        } header: {
                            if pitch.id == model.open.first?.id { GroupName(String(localized: "Pitches")) }
                        }
                    }
                    Section(named: String(localized: "Drafts")) {
                        if model.drafts?.isEmpty == true {
                            Text("No drafts yet. Start one from a pitch, or with New draft.")
                                .foregroundStyle(Ink.inkMuted)
                        }
                        ForEach(model.drafts ?? []) { draft in
                            NavigationLink(value: MorePlace.draft(draft.id)) {
                                VStack(alignment: .leading, spacing: 5) {
                                    Text(draft.title).font(.rowTitle).foregroundStyle(Ink.ink)
                                        .lines(3)
                                    Text(line(draft)).font(.meta).foregroundStyle(Ink.inkMuted)
                                }
                                .accessibilityElement(children: .combine)
                            }
                            // Not a destructive role: that takes the row away before the question
                            // is answered.
                            .swipeActions(allowsFullSwipe: false) {
                                Button("Delete", systemImage: "trash") { asked = draft }
                                    .tint(Ink.danger.color)
                            }
                            .contextMenu {
                                Button("Delete", systemImage: "trash", role: .destructive) {
                                    asked = draft
                                }
                            }
                        }
                    }
                }
                .raisedRows()
            }
            .readableRows()
            .onPaper()
            .refreshable { await model.load() }
        }
        .placeTitle(String(localized: "Writing desk"))
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("New draft", systemImage: "square.and.pencil") { isStarting = true }
                    .barSign()
            }
        }
        .sheet(isPresented: $isStarting) {
            NewDraftSheet { title, format in
                made = .draft(try await model.start(title, format).id)
            }
        }
        .navigationDestination(item: $made) { $0.screen }
        .alert(
            "Delete “\(asked?.title ?? "")”?",
            isPresented: Binding(get: { asked != nil }, set: { if !$0 { asked = nil } }),
            presenting: asked
        ) { draft in
            Button("Delete draft", role: .destructive) { act { try await model.remove(draft) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("A draft does not go to Deleted. This cannot be undone.")
        }
        .onChange(of: app.changes) { model.read() }
        .onAppear {
            model.read()
            Task { await model.load() }
        }
    }

    private func line(_ draft: Draft) -> String {
        [
            draft.format.words, draft.publishedAt == nil ? nil : "published",
            age(of: draft.updatedAt),
        ]
        .compactMap { $0 }.joined(separator: " · ")
    }

    private func act(_ change: @escaping () async throws -> Void) {
        Task {
            do { try await change() } catch { app.say(error) }
        }
    }
}

/// A pitch, as the rows of its section.
private struct PitchRows: View {
    let pitch: Pitch
    let isWriting: Bool
    let isBusy: Bool
    let write: () -> Void
    let dismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("\(pitch.format.words) · \(age(of: pitch.createdAt))")
                .font(.meta).foregroundStyle(Ink.inkMuted)
            Text(pitch.topic)
                .font(.heading).foregroundStyle(Ink.ink)
                .accessibilityAddTraits(.isHeader)
            Text(pitch.angle).font(.prose).foregroundStyle(Ink.inkReading)
            Text("Why now: \(pitch.whyNow)").font(.label).foregroundStyle(Ink.ink)
        }
        DisclosureGroup("Claims, checked by the Librarian") {
            ForEach(Array(pitch.claims.enumerated()), id: \.offset) { _, claim in
                VStack(alignment: .leading, spacing: 6) {
                    Text(claim.text).foregroundStyle(Ink.ink)
                    PitchSources(sources: claim.sources)
                }
            }
        }
        DisclosureGroup("From your reading") { PitchSources(sources: pitch.support) }
        Button(action: write) {
            Label {
                Text(isWriting ? "Writing a starter draft…" : "Write a starter draft")
            } icon: {
                if isWriting { ProgressView() } else { Image(systemName: "square.and.pencil") }
            }
        }
        .rowAction()
        .disabled(isBusy)
        Button("Not interested", systemImage: "hand.thumbsdown", action: dismiss)
            .rowAction()
            .disabled(isBusy)
    }
}

/// What a pitch rests on, an item at a time: a highlight and the note on it carry the same words,
/// so a line is written once.
private struct PitchSources: View {
    let sources: [ResolvedSource]

    private struct Said: Hashable {
        var quote: String?
        var note: String?
    }

    private struct Source: Identifiable {
        var id: String
        var title: String
        var said: [Said] = []
    }

    private var items: [Source] {
        var items: [Source] = []
        for source in sources {
            let at = items.firstIndex { $0.id == source.itemId } ?? items.count
            if at == items.count { items.append(Source(id: source.itemId, title: source.title)) }
            let said = Said(quote: source.quote, note: source.note)
            if said != Said(), !items[at].said.contains(said) { items[at].said.append(said) }
        }
        return items
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(items) { item in
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.title).font(.meta).foregroundStyle(Ink.ink)
                    ForEach(item.said, id: \.self) { said in
                        if let quote = said.quote {
                            Text("“\(quote)”").font(.quote).foregroundStyle(Ink.inkReading)
                        }
                        if let note = said.note {
                            Text("Your note: \(note)").font(.meta).foregroundStyle(Ink.inkReading)
                        }
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

private struct NewDraftSheet: View {
    let start: (String, PitchFormat) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var format = PitchFormat.linkedin
    @State private var isStarting = false
    @State private var error: String?
    @FocusState private var isTyping: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Title of a new draft", text: $title, axis: .vertical)
                        .lineLimit(1...4)
                        .focused($isTyping)
                    FormatPicker(format: $format)
                } footer: {
                    if let error { Text(error).foregroundStyle(Ink.danger) }
                }
                .raisedRows()
            }
            .onPaper()
            .navigationTitle("New draft")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", role: .close) { dismiss() }
                        .barSign().keyboardShortcut(.cancelAction)
                }
                ToolbarItem(placement: .confirmationAction) {
                    SaveButton(words: String(localized: "Start the draft"), isSaving: isStarting) { begin() }
                        .disabled(isStarting || title.trimmed.isEmpty)
                }
            }
        }
        .partSheet([.medium])
        .onAppear { isTyping = true }
    }

    private func begin() {
        isStarting = true
        error = nil
        Task {
            defer { isStarting = false }
            do {
                try await start(DraftModel.line(title), format)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

struct FormatPicker: View {
    @Binding var format: PitchFormat

    var body: some View {
        Picker("Format", selection: $format) {
            ForEach(PitchFormat.all, id: \.self) { Text($0.words).tag($0) }
        }
    }
}
