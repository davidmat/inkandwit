import SwiftUI

extension SourceContent {
    static let choices: [SourceContent] = [.auto, .feed, .page]

    var words: String {
        switch self {
        case .feed: String(localized: "What the feed sends")
        case .page: String(localized: "The full page")
        default: String(localized: "Automatic")
        }
    }

    var meaning: String {
        switch self {
        case .feed: String(localized: "Always what the feed sends.")
        case .page: String(localized: "Always the page, as Ink & Wit reads it.")
        default:
            String(
                localized: "Whole posts open as the feed sends them; openings and links open as their page.")
        }
    }
}

/// What a member sets of a source. Only what differs from the source is sent, so what was changed
/// elsewhere meanwhile stays.
struct SourceForm: Equatable {
    var name: String
    var folder: String?
    var content: SourceContent

    init(_ source: SyncSource) {
        // The source's own name is no name of the member's.
        name = source.title == source.feedTitle ? "" : source.title ?? ""
        folder = source.folder
        content = source.content
    }

    func changes(from source: SyncSource) -> [String: String?] {
        let before = SourceForm(source)
        var changes: [String: String?] = [:]
        let name = self.name.trimmed
        if name != before.name { changes.updateValue(name.isEmpty ? nil : name, forKey: "title") }
        if folder != before.folder { changes.updateValue(folder, forKey: "folder") }
        if content != before.content { changes.updateValue(content.rawValue, forKey: "content") }
        return changes
    }
}

/// One source: its name, its folder, what of it opens first and how it does.
struct SourceSettings: View {
    /// As it is now, which a check can change.
    let source: SyncSource
    let folders: [String]
    let leave: () -> Void

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var form: SourceForm
    /// As it was when this was opened.
    @State private var opened: SyncSource
    @State private var isNaming = false
    @State private var newFolder = ""
    @State private var isSaving = false
    @State private var isChecking = false
    @State private var error: String?

    init(source: SyncSource, folders: [String], leave: @escaping () -> Void) {
        self.source = source
        self.folders = folders
        self.leave = leave
        _form = State(initialValue: SourceForm(source))
        _opened = State(initialValue: source)
    }

    var body: some View {
        Form {
            Group {
                Section {
                    TextField(ownName, text: $form.name)
                        .submitLabel(.done)
                        .accessibilityLabel("Name")
                } header: {
                    GroupName(String(localized: "Name"))
                } footer: {
                    if let error {
                        Text(error).foregroundStyle(Ink.danger)
                    } else {
                        Text("Leave it empty to use the source's own name.").groupWords()
                    }
                }
                Section {
                    Picker("Folder", selection: $form.folder) {
                        Text("None").tag(String?.none)
                        ForEach(allFolders, id: \.self) { Text($0).tag(String?.some($0)) }
                    }
                    .tint(Ink.inkMuted.color)
                    Button("New folder…") {
                        newFolder = ""
                        isNaming = true
                    }
                    .rowAction()
                }
                Section {
                    Picker("Open entries as", selection: $form.content) {
                        ForEach(SourceContent.choices, id: \.self) { Text($0.words).tag($0) }
                    }
                    .tint(Ink.inkMuted.color)
                } footer: {
                    Text(form.content.meaning).groupWords()
                }
                checks
                Section {
                    Button("Unsubscribe", role: .destructive, action: leave)
                        .foregroundStyle(Ink.danger)
                }
            }
            .raisedRows()
        }
        .foregroundStyle(Ink.ink)
        .onPaper()
        .navigationTitle(source.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                SaveButton(isSaving: isSaving, save: save)
                    .disabled(isSaving || form.changes(from: opened).isEmpty)
            }
        }
        .alert("New folder", isPresented: $isNaming) {
            TextField("Name", text: $newFolder)
            Button("Choose") {
                let name = String(newFolder.trimmed.prefix(100))
                if !name.isEmpty { form.folder = name }
            }
            Button("Cancel", role: .cancel) {}
        }
    }

    private var ownName: String {
        source.feedTitle ?? URL(string: source.address)?.host().map(bareHost) ?? source.address
    }

    private var allFolders: [String] {
        Set(folders + [form.folder].compactMap { $0 }).sorted {
            $0.localizedStandardCompare($1) == .orderedAscending
        }
    }

    /// How the source does, and a way to ask it now.
    private var checks: some View {
        Section {
            if let trouble = source.trouble {
                Text(trouble).foregroundStyle(Ink.danger)
            }
            LabeledContent(
                "Last checked",
                value: source.lastCheckedAt.map { age(of: $0) } ?? String(localized: "Not yet"))
            Button(isChecking ? "Checking…" : "Check now", action: check)
                .rowAction()
                .disabled(isChecking)
            if let site = source.siteUrl.flatMap({ URL(string: $0) }) {
                Link("Open the site", destination: site).rowAction()
            }
        } footer: {
            Text(source.address).groupWords().textSelection(.enabled)
                .accessibilityLabel("Address").accessibilityValue(source.address)
        }
    }

    private func save() {
        guard !isSaving else { return }
        isSaving = true
        error = nil
        Task {
            defer { isSaving = false }
            do {
                try await app.library.change(source, form.changes(from: opened))
                dismiss()
            } catch is CancellationError {} catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func check() {
        guard !isChecking else { return }
        isChecking = true
        error = nil
        Task {
            defer { isChecking = false }
            do { try await app.library.check(source) } catch is CancellationError {} catch {
                self.error = error.localizedDescription
            }
        }
    }
}
