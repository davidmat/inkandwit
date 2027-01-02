import SwiftUI

/// A draft while it is written. What is typed is saved by itself, on the phone and then with the
/// API, and never over words that were written elsewhere meanwhile (decision 1115).
@Observable
final class DraftModel {
    private(set) var id: String
    private let library: Library
    /// The draft as it was last read, for its sources and where it was published.
    private(set) var draft: Draft?
    private(set) var failure: Failure?
    var title = ""
    /// The text as the editor shows it: a source's mark as its number.
    var text = ""
    var format = PitchFormat.linkedin

    private struct Words: Equatable {
        var title: String
        var body: String
        var format: PitchFormat
    }

    /// The words as they were last saved or read, and the version the next ones are written on.
    private var saved: Words?
    private var base = 0.0
    /// The sources by their numbers. A number stays with its source for as long as this is open.
    private(set) var keys: [String] = []
    private(set) var isNumbered = true
    /// What stands between an article's title and its text, where the text opens with the title: the
    /// editor leaves that line out, and it follows the title's own field.
    private var gap: String?
    private var isOpen = false

    init(id: String, library: Library) {
        self.id = id
        self.library = library
        read()
    }

    /// A title is one line of words, as long as the API takes one.
    static func line(_ title: String) -> String {
        var line = title.split(whereSeparator: \.isNewline).joined(separator: " ").trimmed
        while line.utf16.count > DraftText.titleLimit { line.removeLast() }
        return line.trimmed
    }

    private var words: Words? {
        guard let saved else { return nil }
        var title = Self.line(title)
        if title.isEmpty { title = saved.title }
        var body = isNumbered ? DraftText.stored(text, keys) : text
        // A post has no title in it.
        if format == .article, let gap {
            // Under a title that stood alone, the first words begin a paragraph of their own.
            body = "# \(title)\(gap.isEmpty && !body.isEmpty ? "\n\n" : gap)\(body)"
        }
        return Words(title: title, body: body, format: format)
    }

    var body: String { words?.body ?? "" }
    var isChanged: Bool { words != saved }
    var citations: [DraftCitation] {
        keys.compactMap { key in draft?.citations.first { DraftText.key($0) == key } }
    }
    /// What may not be published any more, and keeps the draft from leaving.
    var isBlocked: Bool { draft?.citations.contains { !$0.publishable } == true }
    var leaving: String {
        DraftText.leaving(
            format, title: words?.title ?? "", body: body, citations: draft?.citations ?? [])
    }

    func number(of citation: DraftCitation) -> Int {
        (keys.firstIndex(of: DraftText.key(citation)) ?? 0) + 1
    }

    func load() async {
        if !isOpen {
            // What became of words once written in it is not what is opened now.
            library.kept.open(draft: id)
            isOpen = true
        }
        do {
            try await library.readDrafts()
            failure = nil
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
        follow()
        if draft == nil, failure == nil {
            failure = Failure(words: String(localized: "This draft is not here any more."), status: 404)
        }
    }

    /// Takes what became of the draft since: its new version once these words were saved, or the
    /// words of another device where nothing was written here.
    func follow() {
        if let other = library.kept.apart[id] {
            id = other
            library.kept.open(draft: other)
        }
        read()
    }

    private func read() {
        guard let now = library.kept.draft(id) else { return }
        draft = now
        let there = Words(title: now.title, body: now.body, format: now.format)
        if case .draft(_, _, _, _, let written)? = library.kept.waitingDraft(id) {
            base = written
            if saved == nil { show(there) }
        } else if there == saved {
            base = now.updatedAt
        } else if !isChanged {
            base = now.updatedAt
            show(there)
        }
        if isNumbered {
            for citation in now.citations where !keys.contains(DraftText.key(citation)) {
                keys.append(DraftText.key(citation))
            }
        }
    }

    private func show(_ words: Words) {
        saved = words
        title = words.title
        format = words.format
        keys = draft?.citations.map(DraftText.key) ?? []
        let under = words.format == .article ? DraftText.underTitle(words.body, words.title) : nil
        gap = under?.gap
        let body = under?.text ?? words.body
        isNumbered = DraftText.isNumberable(body, keys)
        text = isNumbered ? DraftText.numbered(body, keys) : body
    }

    /// Saves what was written. Signed out, there is nobody to save it for.
    func save() throws {
        follow()
        guard let words, words != saved, words.body.utf16.count <= DraftText.limit,
            library.me != nil
        else { return }
        try library.make(
            .draft(id: id, title: words.title, body: words.body, format: words.format, base: base))
        saved = words
    }

    /// Records where it was published, or that it was not. The words go first.
    func publish(at address: String?) async throws {
        try save()
        await library.sync()
        follow()
        guard library.kept.waitingDraft(id) == nil else { throw library.failure ?? .unreachable }
        let id = self.id
        try await library.draft {
            guard let address else { return try await library.api.notPublished(id) }
            return try await library.api.published(id, at: address)
        }
        follow()
    }
}

struct DraftScreen: View {
    let id: String
    @Environment(AppModel.self) private var app

    var body: some View { DraftPage(id: id, library: app.library) }
}

private struct DraftPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    @State private var model: DraftModel
    @State private var address = ""
    @State private var isPublishing = false

    init(id: String, library: Library) {
        _model = State(wrappedValue: DraftModel(id: id, library: library))
    }

    var body: some View {
        Loaded(thing: model.draft, failure: model.failure, load: model.load) { draft in
            Form {
                Group {
                    editor
                    sources
                    published(draft)
                }
                .raisedRows()
            }
            .scrollDismissesKeyboard(.interactively)
            .readableRows()
            .onPaper()
        }
        .navigationTitle("Draft")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if model.draft != nil {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button("Copy", systemImage: "doc.on.doc") { copy() }
                        .barSign()
                        .disabled(model.isBlocked)
                    ShareLink(item: model.leaving).barSign().disabled(model.isBlocked)
                }
            }
        }
        // Saved once the typing rests, and when the page or the app is left before that.
        .task(id: Typed(title: model.title, text: model.text, format: model.format)) {
            guard (try? await Task.sleep(for: .seconds(1.5))) != nil else { return }
            save()
        }
        .onDisappear { save() }
        .onChange(of: phase) { if phase != .active { save() } }
        .onChange(of: app.changes) { model.follow() }
        .task { await model.load() }
    }

    private struct Typed: Equatable {
        var title: String
        var text: String
        var format: PitchFormat
    }

    @ViewBuilder private var editor: some View {
        Section {
            TextField("Title", text: $model.title, axis: .vertical)
                .font(.heading)
                .foregroundStyle(Ink.ink)
            FormatPicker(format: $model.format)
        }
        Section {
            TextField("Write here", text: $model.text, axis: .vertical)
                .font(.prose)
                .foregroundStyle(Ink.inkReading)
                .lineLimit(8...)
                .accessibilityLabel("Draft")
        } header: {
            VStack(alignment: .leading, spacing: 4) {
                Text("\(DraftText.length(model.body)) characters")
                if let problem = DraftText.problem(model.format, model.body) {
                    Text(problem).foregroundStyle(Ink.danger)
                }
            }
            .groupWords()
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if model.format == .x { Text("Separate posts with a line holding only ---.") }
                if !model.keys.isEmpty {
                    Text(
                        model.format == .article
                            ? "A mark such as [source 1] ties a claim to its source. A copied article lists its sources at its end."
                            : "A mark such as [source 1] ties a claim to its source. Marks are left out when you copy or share."
                    )
                }
            }
            .groupWords()
        }
    }

    private var sources: some View {
        Section(named: String(localized: "Sources")) {
            if model.citations.isEmpty {
                Text("This draft cites nothing from your library.").foregroundStyle(Ink.inkMuted)
            }
            ForEach(model.citations, id: \.self) { citation in
                NavigationLink(value: LibraryPlace.item(citation.itemId)) { source(citation) }
                    .disabled(citation.itemId.isEmpty)
            }
        }
    }

    private func source(_ citation: DraftCitation) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("\(model.number(of: citation))").font(.rowTitle).foregroundStyle(Ink.ink)
            VStack(alignment: .leading, spacing: 4) {
                Text(citation.title).font(.rowTitle).foregroundStyle(Ink.ink)
                if citation.owner, let note = citation.note {
                    Text("Your note: \(note)").font(.meta).foregroundStyle(Ink.inkReading)
                } else if let quote = citation.quote {
                    Text("“\(quote)”").font(.quote).foregroundStyle(Ink.inkReading)
                }
                if !citation.publishable {
                    Text(
                        citation.itemId.isEmpty
                            ? "Remove its mark from the text."
                            : "Marked “not for publication” or “do not process”: remove it."
                    )
                    .font(.label).foregroundStyle(Ink.danger)
                }
            }
            .multilineTextAlignment(.leading)
        }
        .accessibilityElement(children: .combine)
    }

    private func published(_ draft: Draft) -> some View {
        Section(named: String(localized: "Published")) {
            if let at = draft.publishedAt {
                Text("Published \(age(of: at))").foregroundStyle(Ink.ink)
                if let words = draft.publishedUrl, let url = webAddress(words) {
                    Link(words, destination: url)
                }
                Button("Not published") { publish(at: nil) }.rowAction().disabled(isPublishing)
            } else {
                TextField("Link to where you published it", text: $address)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button("Mark published") { publish(at: link(in: address)) }
                    .rowAction()
                    .disabled(isPublishing || model.isBlocked || link(in: address) == nil)
            }
        }
    }

    private func save() {
        do { try model.save() } catch { app.say(error) }
    }

    private func copy() {
        save()
        UIPasteboard.general.string = model.leaving
        app.notice = Notice(words: String(localized: "Copied. Paste it where you publish."))
    }

    private func publish(at address: String?) {
        isPublishing = true
        Task {
            defer { isPublishing = false }
            do {
                try await model.publish(at: address)
                app.notice = Notice(
                    words: address == nil
                        ? String(localized: "Marked not published.")
                        : String(
                            localized: "Marked published. The Publicist will not pitch this topic again."))
            } catch {
                app.say(error)
            }
        }
    }
}
