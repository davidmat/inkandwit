import SwiftUI

/// Add: a link to save. Files come with the share extension (part 2 of #58).
struct AddSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var isSaving = false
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
    }

    private func save() async {
        guard !isSaving, let url = link(in: text) else { return }
        isSaving = true
        error = nil
        defer { isSaving = false }
        do {
            let saved = try await app.api.save(url)
            app.notice = Notice(words: "Saved to \((saved.shelf ?? .reading).words).")
            app.libraryChanged()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct AccountSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var isLeaving = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(app.me?.name ?? "Your library").font(.heading)
                        Text(AppEnvironment.web.host() ?? "").font(.meta)
                            .foregroundStyle(Ink.inkMuted)
                    }
                    .foregroundStyle(Ink.ink)
                }
                Section {
                    // The account's own affairs are the web app's (docs/accounts.md).
                    Link(destination: AppEnvironment.web.appending(path: "membership")) {
                        Label("Membership", systemImage: "person.text.rectangle")
                    }
                    Link(destination: AppEnvironment.web) {
                        Label("Open the web app", systemImage: "safari")
                    }
                }
                Section {
                    Button("Sign out", role: .destructive) {
                        isLeaving = true
                        Task { await app.signOut() }
                    }
                    .foregroundStyle(Ink.danger)
                    .disabled(isLeaving)
                } footer: {
                    Text(version).font(.meta)
                }
            }
            .font(.label)
            .onPaper()
            .navigationTitle("Account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
        }
        .task { await app.loadMe() }
    }

    private var version: String {
        let info = Bundle.main.infoDictionary
        let short = info?["CFBundleShortVersionString"] as? String ?? ""
        let build = info?["CFBundleVersion"] as? String ?? ""
        return "Version \(short) (\(build))"
    }
}
