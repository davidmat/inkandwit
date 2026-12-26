import SwiftUI

/// Add: a link to save, or a PDF or an EPUB from Files.
struct AddSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var isSaving = false
    @State private var isChoosing = false
    @State private var error: String?
    @FocusState private var isTyping: Bool

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    TextField("Paste a link", text: $text)
                        .font(.label)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.done)
                        .focused($isTyping)
                        .onSubmit { Task { await save() } }
                    PasteButton(payloadType: String.self) { pasted in
                        guard let first = pasted.first else { return }
                        text = link(in: first) ?? first
                    }
                    .labelStyle(.iconOnly)
                    .buttonBorderShape(.capsule)
                    .tint(Ink.action.color)
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 56)
                .risoCard()
                if let error { Text(error).font(.meta).foregroundStyle(Ink.danger) }
                Button {
                    Task { await save() }
                } label: {
                    Text(isSaving ? "Saving…" : "Save").frame(maxWidth: .infinity)
                }
                .buttonStyle(FilledButton())
                .disabled(isSaving || link(in: text) == nil)
                Button("Choose a PDF or an EPUB", systemImage: "doc") { isChoosing = true }
                    .font(.label)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .disabled(isSaving)
                Spacer(minLength: 0)
            }
            .padding(20)
            .background(Ink.paper.color.ignoresSafeArea())
            .navigationTitle("Add")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium])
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
        guard let url = link(in: text) else { return }
        await keep {
            do {
                return try await app.api.save(url)
            } catch let failure as Failure where failure.isOffline && app.keepLink(url) {
                return nil
            }
        }
    }

    private func upload(_ file: URL) async {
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

/// Who is signed in, and what the tab bar has no place for: the Collections, the Writing desk,
/// what was deleted and Membership (decision 1114).
struct AccountSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var path = MorePlace.first
    @State private var isLeaving = false
    @State private var unsaved = 0

    var body: some View {
        NavigationStack(path: $path) {
            List {
                Group {
                    Section {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(app.me?.name ?? "Your library").font(.heading)
                            Text(AppEnvironment.web.host() ?? "").font(.meta)
                                .foregroundStyle(Ink.inkMuted)
                        }
                        .foregroundStyle(Ink.ink)
                    }
                    Section {
                        ForEach([MorePlace.collections, .desk, .deleted, .membership], id: \.self) {
                            place in
                            NavigationLink(value: place) {
                                Label(place.words, systemImage: place.symbol)
                            }
                        }
                    }
                    Section {
                        Link(destination: AppEnvironment.web) {
                            Label("Open the web app", systemImage: "safari")
                        }
                    }
                    Section {
                        Button("Sign out", role: .destructive) {
                            isLeaving = true
                            Task {
                                unsaved = await app.stillWaiting()
                                if unsaved == 0 { await app.signOut() }
                            }
                        }
                        .alert(
                            unsaved == 1
                                ? "Something you did offline is not saved yet."
                                : "\(unsaved) things you did offline are not saved yet.",
                            isPresented: Binding(get: { unsaved > 0 }, set: { if !$0 { unsaved = 0 } })
                        ) {
                            Button("Sign out and delete", role: .destructive) {
                                Task { await app.signOut() }
                            }
                            Button("Stay signed in", role: .cancel) { isLeaving = false }
                        } message: {
                            Text("Ink & Wit saves them when you open it with a connection.")
                        }
                        .foregroundStyle(Ink.danger)
                        .disabled(isLeaving)
                    } footer: {
                        Text(version).font(.meta)
                    }
                }
                .raisedRows()
            }
            .font(.label)
            .foregroundStyle(Ink.ink)
            .onPaper()
            .navigationTitle("Account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
            .navigationDestination(for: MorePlace.self) { $0.screen }
            .libraryPlaces()
        }
        .overlay(alignment: .bottom) { NoticeBar().padding(.bottom, 16) }
        .task { await app.loadMe() }
    }

    private var version: String {
        let info = Bundle.main.infoDictionary
        let short = info?["CFBundleShortVersionString"] as? String ?? ""
        let build = info?["CFBundleVersion"] as? String ?? ""
        return "Version \(short) (\(build))"
    }
}
