import SwiftUI

/// The item's details: what it says in short, why it matters, its Topics and tags, what was marked,
/// what the Librarian connected it to, and what it is kept from.
struct DetailsSheet: View {
    let model: ItemModel
    let sharing: Sharing
    let reveal: (Highlight) -> Void
    /// Opens what a row leads to, in place of this sheet.
    let go: (LibraryPlace) -> Void

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var details: DetailsModel
    /// The highlight whose note is written, over the details.
    @State private var opened: Highlight?
    @State private var removing: Highlight?
    @State private var dismissing: Set<String> = []

    init(
        model: ItemModel, sharing: Sharing, library: Library, reveal: @escaping (Highlight) -> Void,
        go: @escaping (LibraryPlace) -> Void
    ) {
        self.model = model
        self.sharing = sharing
        self.reveal = reveal
        self.go = go
        _details = State(wrappedValue: DetailsModel(id: model.id, library: library))
    }

    private var enrichment: ItemEnrichment? { details.enrichment }

    var body: some View {
        NavigationStack {
            List {
                Group {
                    if let report = sharing.report {
                        Section(named: String(localized: "With the admin")) {
                            SharedRows(sharing: sharing, report: report)
                        }
                    }
                    if let summary = enrichment?.summary {
                        Section(named: String(localized: "Summary")) { Text(summary).font(.prose) }
                    }
                    if let points = enrichment?.keyPoints, !points.isEmpty {
                        Section(named: String(localized: "Key points")) {
                            ForEach(points, id: \.self) { Text($0).font(.prose) }
                        }
                    }
                    if let why = enrichment?.whyItMatters {
                        Section(named: String(localized: "Why it matters to you")) { Text(why).font(.prose) }
                    }
                    topics
                    Section(named: String(localized: "Highlights and notes")) { marks }
                    if !details.links.isEmpty {
                        Section(named: String(localized: "Links")) { ForEach(details.links) { link($0) } }
                    }
                    if let item = model.item {
                        Section(named: String(localized: "About")) { About(item: item) }
                        ForEach(Held.allCases) { held in
                            Section {
                                Toggle(held.words, isOn: holding(item, from: held))
                            } footer: {
                                Text(held.meaning).groupWords()
                            }
                        }
                    }
                }
                .foregroundStyle(Ink.inkReading)
                .raisedRows()
            }
            .onPaper()
            .navigationTitle("Details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", role: .close) { dismiss() }
                        .barSign().keyboardShortcut(.cancelAction)
                }
            }
        }
        .partSheet()
        .sheet(item: $opened) { HighlightSheet(model: model, highlight: $0) }
        // What was removed here is undone here: the app's own notice is behind this sheet.
        .overlay(alignment: .bottom) { NoticeBar().padding(.bottom, 16) }
        .onAppear { app.isCovered = true }
        .onDisappear { app.isCovered = false }
        .task { await details.load() }
        .task {
            // A capture is described in the background: looked for again for a minute.
            for _ in 0..<12 {
                guard model.highlights.contains(where: { $0.capture?.descriptionStatus == .pending }),
                    (try? await Task.sleep(for: .seconds(5))) != nil
                else { return }
                await app.library.sync()
            }
        }
    }

    // MARK: What it belongs to

    @ViewBuilder private var topics: some View {
        let (topics, tags) = (enrichment?.topics ?? [], enrichment?.tags ?? [])
        if !topics.isEmpty || !tags.isEmpty {
            Section(named: topics.isEmpty ? String(localized: "Tags") : String(localized: "Topics")) {
                ForEach(topics) { topic in
                    Button {
                        open(topic)
                    } label: {
                        Text(topic.name).font(.rowTitle).foregroundStyle(Ink.ink)
                            .multilineTextAlignment(.leading)
                    }
                    .accessibilityHint(
                        details.page(of: topic) == nil ? "Searches for the Topic" : "Opens its page")
                }
                if !tags.isEmpty {
                    Text(tags.map { "#\($0.name)" }.joined(separator: "  "))
                        .font(.label).foregroundStyle(Ink.inkMuted)
                        .accessibilityLabel("Tags: \(tags.map(\.name).joined(separator: ", "))")
                }
            }
        }
    }

    /// A Topic is a page of the Encyclopedia. One that has none yet is looked for.
    private func open(_ topic: Topic) {
        if let page = details.page(of: topic) {
            go(.page(page))
        } else {
            dismiss()
            Doorbell.shared.search = SearchAsk(
                words: "", topic: SearchPlace(id: topic.id, name: topic.name))
        }
    }

    private func link(_ link: ItemLink) -> some View {
        let other = link.other(than: model.id)
        return Button {
            follow(other)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(link.words(from: model.id)).font(.meta).foregroundStyle(Ink.inkMuted)
                Text(other.title ?? String(localized: "Untitled")).font(.rowTitle).foregroundStyle(Ink.ink)
                Text(link.explanation).font(.label)
                ForEach(link.passages, id: \.self) { passage in
                    Text("“\(passage)”").font(.quote).foregroundStyle(Ink.inkMuted).lines(4)
                }
            }
            .multilineTextAlignment(.leading)
        }
        .disabled(dismissing.contains(link.id))
        .swipeActions { dismissal(of: link).tint(Ink.inkMuted.color) }
        .contextMenu { dismissal(of: link) }
    }

    /// Opens the other end: a page, an item, or the passage of an item it is about.
    private func follow(_ end: LinkEnd) {
        if end.type == .page {
            go(.page(end.id))
        } else if end.itemId == model.id {
            if let highlight = model.highlights.first(where: { $0.id == end.id }) { reveal(highlight) }
        } else {
            go(.item(end.itemId ?? end.id, at: end.type == .highlight ? end.id : nil))
        }
    }

    private func dismissal(of link: ItemLink) -> some View {
        Button("Dismiss", systemImage: "xmark") { dismiss(link) }
    }

    private func dismiss(_ link: ItemLink) {
        guard dismissing.insert(link.id).inserted else { return }
        let place = details.links.firstIndex { $0.id == link.id } ?? 0
        Task {
            defer { dismissing.remove(link.id) }
            do {
                try await details.dismiss(link)
                app.notice = Notice(words: String(localized: "Link dismissed.")) { [app, details] in
                    Task {
                        do { try await details.bringBack(link, at: place) } catch { app.say(error) }
                    }
                }
            } catch { app.say(error) }
        }
    }

    private func holding(_ item: Item, from held: Held) -> Binding<Bool> {
        Binding {
            held.isOn(item)
        } set: { isOn in
            do { try model.hold(from: held, isOn) } catch { app.say(error) }
        }
    }

    // MARK: What was marked

    @ViewBuilder private var marks: some View {
        if model.highlights.isEmpty {
            Text("Select words in the text to highlight them.").foregroundStyle(Ink.inkMuted)
        }
        ForEach(model.highlights) { highlight in
            Button {
                reveal(highlight)
            } label: {
                VStack(alignment: .leading, spacing: 8) {
                    if highlight.capture != nil {
                        Text(highlight.title).font(.meta).foregroundStyle(Ink.inkMuted)
                        CaptureView(highlight: highlight)
                    }
                    if !highlight.quote.isEmpty { Text(highlight.quote).font(.quote) }
                    if let note = model.note(on: highlight.id) {
                        Text(note.body).font(.label).foregroundStyle(Ink.ink)
                    }
                }
                .multilineTextAlignment(.leading)
                .padding(.leading, 14)
                .overlay(alignment: .leading) { Ink.pink.color.frame(width: 4) }
            }
            .disabled(!highlight.hasPlace)
            .swipeActions { removal(of: highlight) }
            .contextMenu {
                Button(
                    model.note(on: highlight.id) == nil ? "Add note" : "Edit note",
                    systemImage: "square.and.pencil"
                ) { opened = highlight }
                if !highlight.quote.isEmpty {
                    Button("Copy", systemImage: "doc.on.doc") {
                        UIPasteboard.general.string = highlight.quote
                    }
                }
                ShareLink(item: model.shared(highlight))
                removal(of: highlight)
            }
            .removalQuestion(
                highlight,
                isAsked: Binding(
                    get: { removing?.id == highlight.id }, set: { if !$0 { removing = nil } })
            ) { remove(highlight) }
        }
    }

    private func removal(of highlight: Highlight) -> some View {
        // Red by its tint: the role would take the row away before the question is answered.
        Button("Remove", systemImage: "trash") {
            if model.isMoreThanWords(highlight) { removing = highlight } else { remove(highlight) }
        }
        .tint(.red)
    }

    private func remove(_ highlight: Highlight) {
        do { try model.remove(highlight, saying: app) } catch { app.say(error) }
    }
}

/// Where an item is from, and when it came.
private struct About: View {
    let item: Item

    var body: some View {
        if let author = item.author {
            LabeledContent(String(localized: "By (author)", defaultValue: "By"), value: author)
        }
        LabeledContent("From", value: item.place)
        if let day = item.published { LabeledContent("Published", value: day) }
        LabeledContent("Saved", value: age(of: item.createdAt))
        LabeledContent("In", value: item.shelf.place)
    }
}
