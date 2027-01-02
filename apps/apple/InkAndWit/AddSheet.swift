import SwiftUI

/// Add: links to save or to subscribe to, each with what Save will do with it, or files.
struct AddSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var model = AddModel()
    @State private var isChoosing = false
    @FocusState private var isTyping: Bool

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        HStack {
                            TextField("Paste a link", text: $model.text)
                                .keyboardType(.URL)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .submitLabel(.done)
                                .focused($isTyping)
                                .onSubmit { Task { await save() } }
                            if model.text.isEmpty {
                                PasteButton(payloadType: String.self) { pasted in
                                    let all = pasted.joined(separator: " ")
                                    let found = links(in: all)
                                    model.text = found.isEmpty ? all : found.joined(separator: " ")
                                }
                                .labelStyle(.iconOnly)
                                .buttonBorderShape(.capsule)
                                .tint(Ink.action.color)
                            } else {
                                Button("Clear", systemImage: "xmark.circle.fill") {
                                    model.text = ""
                                    isTyping = true
                                }
                                .labelStyle(.iconOnly)
                                .buttonStyle(.borderless)
                                .tint(Ink.inkMuted.color)
                                .frame(minWidth: 44, minHeight: 44)
                            }
                        }
                        // The room a finger needs is in the row already.
                        .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 4, trailing: 12))
                    } footer: {
                        if model.isSaving {
                            HStack(spacing: 8) {
                                ProgressView()
                                Text(model.doing ?? String(localized: "Saving…")).lineLimit(2)
                            }
                            .groupWords()
                            .accessibilityElement(children: .combine)
                        } else if let error = model.error {
                            Text(error).foregroundStyle(Ink.danger)
                        } else if let said = model.said {
                            Text(said).groupWords()
                        }
                    }
                    if !model.links.isEmpty {
                        Section {
                            ForEach(model.links, id: \.self) { LinkRow(link: $0, model: model) }
                        }
                    }
                    Section {
                        Button("Choose PDFs, EPUBs or texts", systemImage: "doc") { isChoosing = true }
                            .rowAction()
                    }
                }
                .raisedRows()
            }
            .disabled(model.isSaving)
            .onPaper()
            .task(id: model.links) { await model.check(with: app.api) }
            .navigationTitle("Add")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", role: .close) { dismiss() }
                        .barSign().keyboardShortcut(.cancelAction)
                }
                ToolbarItem(placement: .confirmationAction) {
                    SaveButton(
                        words: model.links.count > 1
                            ? String(localized: "Save \(model.links.count) links")
                            : String(localized: "Save"),
                        isSaving: model.isSaving
                    ) { Task { await save() } }
                    .disabled(model.isSaving || model.links.isEmpty)
                }
            }
        }
        .partSheet([.medium, .large])
        .interactiveDismissDisabled(model.isSaving)
        .onAppear { isTyping = true }
        .fileImporter(
            isPresented: $isChoosing, allowedContentTypes: UploadKind.allCases.map(\.type),
            allowsMultipleSelection: true
        ) { chosen in
            switch chosen {
            case .success(let files): Task { await send(files) }
            case .failure: model.refuse(String(localized: "This file could not be read."))
            }
        }
    }

    private func save() async {
        let words = await model.save(with: app.library) { app.keepLink($0, for: $1) }
        // Done on the keyboard, which put it away.
        if words == nil { isTyping = true }
        await end(words)
    }

    private func send(_ files: [URL]) async {
        let words = await model.send(files, with: app.library) { app.keepFile($0) }
        await end(words)
    }

    /// Closes once nothing is left to do here.
    private func end(_ words: String?) async {
        if let words {
            app.notice = Notice(words: words)
            dismiss()
        }
        await app.library.sync()
    }
}

/// A link, with what Save does with it: the system's own row for a choice.
private struct LinkRow: View {
    let link: String
    let model: AddModel

    var body: some View {
        Picker(
            selection: Binding {
                model.choice(for: link)
            } set: {
                model.pick($0, for: link)
            }
        ) {
            ForEach(model.choices(for: link), id: \.self) { Text(words(for: $0)) }
        } label: {
            Text(addressInWords(link)).lineLimit(1).truncationMode(.middle)
            Text(detail).lineLimit(1)
        }
        .pickerStyle(.menu)
        .tint(Ink.action.color)
    }

    private var detail: String {
        if let source = model.source(of: link) {
            let name = source.title ?? source.label
            return source.isItself ? name : String(localized: "Has a feed: \(name)")
        }
        return model.isChecked(link) ? itemType(ofLink: link).words : String(localized: "Checking…")
    }

    private func words(for choice: AddModel.Choice) -> String {
        switch choice {
        case .reading: String(localized: "Reading")
        case .reference: String(localized: "Reference")
        case .subscribe: String(localized: "Subscribe")
        }
    }
}
