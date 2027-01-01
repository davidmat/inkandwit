import SwiftUI

/// Add: a link to save, or a PDF or an EPUB from Files.
struct AddSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var isSaving = false
    @State private var isChoosing = false
    @State private var error: String?
    /// The file that is on its way, by its name: a large one takes a while.
    @State private var sending: String?
    @FocusState private var isTyping: Bool

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        HStack {
                            TextField("Paste a link", text: $text)
                                .keyboardType(.URL)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .submitLabel(.done)
                                .focused($isTyping)
                                .onSubmit { Task { await save() } }
                            if text.isEmpty {
                                PasteButton(payloadType: String.self) { pasted in
                                    guard let first = pasted.first else { return }
                                    text = link(in: first) ?? first
                                }
                                .labelStyle(.iconOnly)
                                .buttonBorderShape(.capsule)
                                .tint(Ink.action.color)
                            } else {
                                Button("Clear", systemImage: "xmark.circle.fill") {
                                    text = ""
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
                        if isSaving {
                            HStack(spacing: 8) {
                                ProgressView()
                                Text(sending.map { "Sending “\($0)”…" } ?? "Saving…").lineLimit(2)
                            }
                            .groupWords()
                            .accessibilityElement(children: .combine)
                        } else if let error {
                            Text(error).foregroundStyle(Ink.danger)
                        }
                    }
                    Section {
                        Button("Choose a PDF or an EPUB", systemImage: "doc") { isChoosing = true }
                            .rowAction()
                    }
                }
                .raisedRows()
            }
            .disabled(isSaving)
            .onPaper()
            .onChange(of: text) { error = nil }
            .navigationTitle("Add")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", role: .close) { dismiss() }.barSign()
                }
                ToolbarItem(placement: .confirmationAction) {
                    SaveButton(isSaving: isSaving) { Task { await save() } }
                        .disabled(isSaving || link(in: text) == nil)
                }
            }
        }
        .partSheet([.medium])
        .interactiveDismissDisabled(isSaving)
        .onAppear { isTyping = true }
        .fileImporter(isPresented: $isChoosing, allowedContentTypes: UploadKind.allCases.map(\.type)) {
            chosen in
            switch chosen {
            case .success(let file): Task { await upload(file) }
            case .failure: error = "This file could not be read."
            }
        }
    }

    private func save() async {
        guard let url = link(in: text) else {
            // Done on the keyboard, which put it away.
            if !text.trimmed.isEmpty { error = "That is not a web address." }
            isTyping = true
            return
        }
        await keep {
            do {
                return try await app.api.save(url)
            } catch let failure as Failure where failure.isOffline && app.keepLink(url) {
                return nil
            }
        }
    }

    private func upload(_ file: URL) async {
        guard !isSaving else { return }
        sending = file.lastPathComponent
        defer { sending = nil }
        await keep {
            guard let kind = UploadKind(file) else { throw Failure.otherFile }
            // A file of another app's is lent for as long as it is asked for.
            let isLent = file.startAccessingSecurityScopedResource()
            defer { if isLent { file.stopAccessingSecurityScopedResource() } }
            return try await app.api.upload(file, as: kind)
        }
    }

    /// `send` answers nothing for what waits on the phone.
    private func keep(_ send: () async throws -> SaveResponse?) async {
        guard !isSaving else { return }
        isSaving = true
        error = nil
        defer { isSaving = false }
        do {
            let saved = try await send()
            app.notice = Notice(
                words: saved.map { "Saved to \(($0.shelf ?? .reading).words)." }
                    ?? "Kept on this iPhone. It is saved when you are online.")
            dismiss()
            await app.library.sync()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
