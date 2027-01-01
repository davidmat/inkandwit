import SwiftUI

/// The item's details: what it says in short, why it matters, its Topics, and what was marked.
struct DetailsSheet: View {
    let model: ItemModel
    let reveal: (Highlight) -> Void

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var enrichment: ItemEnrichment?
    /// The highlight whose note is written, over the details.
    @State private var opened: Highlight?
    @State private var removing: Highlight?

    var body: some View {
        NavigationStack {
            List {
                Group {
                    if let summary = enrichment?.summary {
                        Section(named: "Summary") { Text(summary).font(.prose) }
                    }
                    if let points = enrichment?.keyPoints, !points.isEmpty {
                        Section(named: "Key points") {
                            ForEach(points, id: \.self) { Text($0).font(.prose) }
                        }
                    }
                    if let why = enrichment?.whyItMatters {
                        Section(named: "Why it matters to you") { Text(why).font(.prose) }
                    }
                    if let topics = enrichment?.topics, !topics.isEmpty {
                        Section(named: "Topics") {
                            Text(topics.map(\.name).joined(separator: " · "))
                        }
                    }
                    Section(named: "Highlights and notes") { marks }
                    if let item = model.item { Section(named: "About") { About(item: item) } }
                }
                .foregroundStyle(Ink.inkReading)
                .raisedRows()
            }
            .onPaper()
            .navigationTitle("Details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", role: .close) { dismiss() }.barSign()
                }
            }
        }
        .partSheet()
        .sheet(item: $opened) { HighlightSheet(model: model, highlight: $0) }
        // What was removed here is undone here: the app's own notice is behind this sheet.
        .overlay(alignment: .bottom) { NoticeBar().padding(.bottom, 16) }
        .onAppear { app.isCovered = true }
        .onDisappear { app.isCovered = false }
        .task {
            enrichment = await app.library.enrichment(model.id)
        }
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
        if let author = item.author { LabeledContent("By", value: author) }
        LabeledContent("From", value: item.place)
        if let day = item.published { LabeledContent("Published", value: day) }
        LabeledContent("Saved", value: age(of: item.createdAt))
        LabeledContent("In", value: item.shelf.place)
    }
}
