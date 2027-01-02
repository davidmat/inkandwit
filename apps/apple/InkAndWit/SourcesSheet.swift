import SwiftUI
import UniformTypeIdentifiers

/// Where the sheet of the sources leads to.
enum SourcePlace: Hashable {
    case subscribe
    case settings(String)
    /// What came of a list from another reader.
    case imported(SourceImport)
}

/// The subscriptions, by folder, with what is unread in each: one is chosen, set up or unsubscribed
/// from, and others are subscribed to.
struct SourcesSheet: View {
    let model: PeriodicalsModel
    @State var path: [SourcePlace] = []

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var leaving: SyncSource?
    @State private var isChoosing = false
    @State private var isImporting = false
    /// Said here: a notice would be behind the sheet.
    @State private var failure: String?

    var body: some View {
        NavigationStack(path: $path) {
            list
                .navigationTitle("Sources")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Close", systemImage: "xmark", role: .close) { dismiss() }
                            .barSign().keyboardShortcut(.cancelAction)
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Subscribe", systemImage: "plus") { path = [.subscribe] }
                            .barSign()
                    }
                }
                .navigationDestination(for: SourcePlace.self) { place in
                    switch place {
                    case .subscribe: SubscribeView { dismiss() }
                    case .settings(let id):
                        if let source = model.sources.first(where: { $0.id == id }) {
                            SourceSettings(source: source, folders: model.folders) {
                                leaving = source
                            }
                        } else {
                            NothingHere(
                                title: String(localized: "Not subscribed any more"), symbol: "newspaper",
                                words: String(localized: "This source is no longer among yours."))
                        }
                    case .imported(let report): ImportReport(report: report)
                    }
                }
        }
        .alert(
            "Unsubscribe from \(leaving?.name ?? "")?",
            isPresented: Binding(get: { leaving != nil }, set: { if !$0 { leaving = nil } }),
            presenting: leaving
        ) { source in
            Button("Unsubscribe", role: .destructive) { unsubscribe(source) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("Its entries leave Feeds. What you saved from it stays in your library.")
        }
        .alert(
            "That did not work",
            isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } }),
            presenting: failure
        ) { _ in
            Button("OK") {}
        } message: {
            Text($0)
        }
    }

    private var list: some View {
        List {
            Group {
                if model.sources.isEmpty {
                    Section {
                        Button("Subscribe to a site or a feed", systemImage: "plus") {
                            path = [.subscribe]
                        }
                        .rowAction()
                    }
                } else {
                    Section { pick(.all, String(localized: "All sources"), systemImage: "newspaper") }
                }
                ForEach(model.folders, id: \.self) { folder in
                    Section {
                        pick(.folder(folder), folder, systemImage: "folder")
                        ForEach(model.sources(in: folder)) { row($0) }
                    }
                }
                if !model.sources(in: nil).isEmpty {
                    Section { ForEach(model.sources(in: nil)) { row($0) } }
                }
                Section {
                    Button(
                        isImporting ? "Adding them…" : "Add a list from another reader",
                        systemImage: "square.and.arrow.down"
                    ) { isChoosing = true }
                    .rowAction()
                    .disabled(isImporting)
                } footer: {
                    Text("Most readers can export what you follow as an OPML file.").groupWords()
                }
            }
            .raisedRows()
            .modifier(NamesBesideIcons())
        }
        .foregroundStyle(Ink.ink)
        .onPaper()
        .fileImporter(isPresented: $isChoosing, allowedContentTypes: Self.lists) { chosen in
            switch chosen {
            case .success(let file): add(file)
            case .failure: failure = String(localized: "This file could not be read.")
            }
        }
    }

    /// The system knows no type for OPML, so it goes by the name of the file.
    private static let lists = [UTType.xml] + [UTType(filenameExtension: "opml")].compactMap { $0 }

    private func pick(_ scope: Kept.Scope, _ name: String, systemImage: String) -> some View {
        choice(scope) { Label(name, systemImage: systemImage) }
    }

    private func row(_ source: SyncSource) -> some View {
        HStack(spacing: 4) {
            choice(.source(source.id)) {
                Label {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(source.name)
                        if let trouble = source.trouble {
                            Text(trouble).font(.meta).foregroundStyle(Ink.danger)
                        } else if source.status == .pending {
                            Text("Being read…").font(.meta).foregroundStyle(Ink.inkMuted)
                        }
                    }
                } icon: {
                    SourceIcon(source.name, source.iconUrl, size: 22)
                }
            }
            Button("Settings of \(source.name)", systemImage: "info.circle") {
                path = [.settings(source.id)]
            }
            .labelStyle(.iconOnly)
            .imageScale(.large)
            .frame(minWidth: 44, minHeight: 32)
            .contentShape(.rect)
            // Its own button in the row: the rest of the row chooses the source.
            .buttonStyle(.borderless)
            .tint(Ink.link.color)
        }
        .swipeActions { leave(source) }
        .contextMenu {
            Button("Settings", systemImage: "info.circle") { path = [.settings(source.id)] }
            if let url = source.siteUrl.flatMap({ URL(string: $0) }) {
                Link(destination: url) { Label("Open the site", systemImage: "safari") }
            }
            leave(source)
        }
    }

    private func choice(_ scope: Kept.Scope, @ViewBuilder _ name: () -> some View) -> some View {
        let count = model.unread(in: scope)
        return Button {
            model.show(scope, model.view, app.library.kept)
            dismiss()
        } label: {
            HStack {
                name()
                Spacer(minLength: 8)
                if model.scope == scope {
                    Image(systemName: "checkmark").foregroundStyle(Ink.link).fontWeight(.semibold)
                }
                if count > 0 {
                    Text("\(count)").foregroundStyle(Ink.inkMuted).monospacedDigit()
                        .accessibilityLabel("\(count) unread")
                }
            }
        }
        .accessibilityAddTraits(model.scope == scope ? .isSelected : [])
    }

    private func leave(_ source: SyncSource) -> some View {
        Button("Unsubscribe", systemImage: "minus.circle") { leaving = source }
            .tint(Ink.danger.color)
    }

    private func unsubscribe(_ source: SyncSource) {
        Task {
            do {
                try await app.library.unsubscribe(source)
                path = []
            } catch is CancellationError {} catch {
                path = []
                failure = error.localizedDescription
            }
        }
    }

    private func add(_ file: URL) {
        isImporting = true
        Task {
            defer { isImporting = false }
            // A file of another app's is lent for as long as it is asked for.
            let isLent = file.startAccessingSecurityScopedResource()
            defer { if isLent { file.stopAccessingSecurityScopedResource() } }
            do {
                // The API says which kind of source has lists.
                let kinds = try await app.api.connectors().connectors
                guard let kind = kinds.first(where: { $0.listFormat != nil })?.kind else {
                    throw Failure.unanswered(200)
                }
                path = [.imported(try await app.library.importSources(kind, file))]
            } catch is CancellationError {} catch {
                failure = error.localizedDescription
            }
        }
    }
}

/// What came of each source in a list: first those that were not added, with why.
struct ImportReport: View {
    let report: SourceImport

    var body: some View {
        List {
            Group {
                Section {
                    Text("\(added.count) of \(report.sources.count) added.").font(.headline)
                } footer: {
                    if !added.isEmpty {
                        Text("Their entries appear as each is read for the first time.").groupWords()
                    }
                }
                group(String(localized: "Not added"), of("refused"))
                group(String(localized: "Already subscribed"), of("subscribed"))
                group(String(localized: "Added"), added)
            }
            .raisedRows()
        }
        .foregroundStyle(Ink.ink)
        .onPaper()
        .navigationTitle("Your list")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var added: [ImportedSource] { of("added") }

    private func of(_ outcome: String) -> [ImportedSource] {
        report.sources.filter { $0.outcome == outcome }
    }

    @ViewBuilder private func group(_ name: String, _ sources: [ImportedSource]) -> some View {
        if !sources.isEmpty {
            Section(named: name) {
                ForEach(sources, id: \.self) { source in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(source.title ?? addressInWords(source.address))
                        if let reason = source.reason {
                            Text(pageWords(reason)).font(.meta).foregroundStyle(Ink.danger)
                        }
                    }
                }
            }
        }
    }
}

/// Subscribe: an address, what it leads to, and a choice of that. The API looks, and nothing is
/// subscribed to before the member chose. Of a page that names no feed one can be made (decision
/// 1012), and a site that is away can be followed all the same.
struct SubscribeView: View {
    let done: () -> Void

    private enum Doing { case looking, making, subscribing }

    @Environment(AppModel.self) private var app
    @State private var text = SubscribeView.asked
    @State private var connector: ConnectorInfo?
    @State private var found: SourceDiscovery?
    /// What was found was made for it, not found there.
    @State private var isMade = false
    @State private var hasFollowed = false
    @State private var doing: Doing?
    @State private var error: String?
    @FocusState private var isTyping: Bool

    var body: some View {
        List {
            Group {
                Section {
                    HStack {
                        TextField("A site or a feed", text: $text)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(.search)
                            .focused($isTyping)
                            .onSubmit { look() }
                        if doing == .looking {
                            ProgressView()
                        } else {
                            PasteButton(payloadType: String.self) { pasted in
                                guard let first = pasted.first else { return }
                                text = link(in: first) ?? first
                                look()
                            }
                            .labelStyle(.iconOnly)
                            .buttonBorderShape(.capsule)
                            .tint(Ink.action.color)
                        }
                    }
                    Button(doing == .looking ? "Looking…" : "Look for feeds") { look() }
                        .rowAction()
                        .disabled(doing != nil || link(in: text) == nil)
                } footer: {
                    if let error {
                        Text(error).foregroundStyle(Ink.danger)
                    } else if found == nil {
                        Text("A blog, a news site, a podcast, a YouTube channel: its address is enough.")
                            .groupWords()
                    }
                }
                if let found {
                    if found.sources.isEmpty { nothing(found) } else { choices(found) }
                }
            }
            .raisedRows()
        }
        .foregroundStyle(Ink.ink)
        .onPaper()
        .navigationTitle("Subscribe")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if hasFollowed {
                ToolbarItem(placement: .confirmationAction) {
                    SaveButton(words: String(localized: "Done"), save: done)
                }
            }
        }
        .onAppear {
            if text.isEmpty { isTyping = true } else if found == nil { look() }
        }
        .onChange(of: text) {
            found = nil
            error = nil
        }
    }

    private func choices(_ found: SourceDiscovery) -> some View {
        Section(named: isMade ? String(localized: "Made from this page") : String(localized: "Found there")) {
            ForEach(found.sources, id: \.settings) { row($0) }
        }
    }

    /// What can still be done where nothing was found.
    private func nothing(_ found: SourceDiscovery) -> some View {
        Section {
            if found.problem != nil {
                // A site that is away now may be there at the next check.
                Button(doing == .subscribing ? "Subscribing…" : "Subscribe anyway") { followAddress() }
                    .rowAction()
                    .disabled(doing != nil)
            } else if let made = connector?.makes, !isMade {
                Button(doing == .making ? "Making it…" : "Make a \(heard(made)) from this page") { make() }
                    .rowAction()
                    .disabled(doing != nil)
            }
        } header: {
            GroupName(
                isMade
                    ? String(localized: "No feed could be made of this page")
                    : String(localized: "Nothing to subscribe to was found there"))
        } footer: {
            if let problem = found.problem {
                Text(pageWords(problem)).groupWords()
            } else if let made = connector?.makes, !isMade {
                Text(
                    "A \(heard(made)) can be made of a page that lists articles, such as a blog's front page. Everyone who asks for this page gets the same one, and the admin sees the page's address, not who asked."
                )
                .groupWords()
            }
        }
    }

    private func row(_ source: DiscoveredSource) -> some View {
        Beside(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(source.title ?? address(source))
                Text([source.detail, address(source)].compactMap { $0 }.joined(separator: " · "))
                    .font(.meta).foregroundStyle(Ink.inkMuted).lines(2)
                if let latest = source.latest.first {
                    Text("Latest: \(latest.title)").font(.meta).foregroundStyle(Ink.inkMuted)
                        .lines(2)
                }
            }
            Spacer(minLength: 0)
            if source.sourceId != nil {
                Label("Subscribed", systemImage: "checkmark")
                    .font(.meta).foregroundStyle(Ink.success)
            } else {
                Button("Subscribe") { subscribe(source) }
                    .buttonStyle(FilledButton(size: .regular))
                    .disabled(doing != nil)
                    .accessibilityLabel("Subscribe to \(source.title ?? address(source))")
            }
        }
    }

    private func address(_ source: DiscoveredSource) -> String {
        let values = source.settings.values.sorted()
        return values.first.flatMap { URL(string: $0) }.map { url in
            bareHost(url.host() ?? "") + url.path()
        } ?? values.first ?? ""
    }

    private func look() {
        guard let url = link(in: text) else { return }
        work(.looking) {
            let (connector, settings) = try await asked(url)
            let answer = try await app.api.discover(connector.kind, settings)
            show(answer, of: url, made: false)
        }
    }

    private func make() {
        guard let url = link(in: text) else { return }
        work(.making) {
            let (connector, settings) = try await asked(url)
            let answer = try await app.api.makeSource(connector.kind, settings)
            show(answer, of: url, made: true)
        }
    }

    private func show(_ answer: SourceDiscovery, of url: String, made: Bool) {
        // The address was changed while the API looked.
        guard link(in: text) == url else { return }
        isMade = made
        found = answer
    }

    /// Follows the address as it was typed, which could not be read now.
    private func followAddress() {
        guard let url = link(in: text) else { return }
        work(.subscribing) {
            let (connector, settings) = try await asked(url)
            try await app.library.subscribe(connector.kind, settings)
            app.notice = Notice(words: String(localized: "Subscribed to \(addressInWords(url))."))
            done()
        }
    }

    /// The sheet closes after the last one there is to choose: a site often has several.
    private func subscribe(_ source: DiscoveredSource) {
        work(.subscribing) {
            let connector = try await connectorThatFinds()
            let made = try await app.library.subscribe(connector.kind, source.settings)
            hasFollowed = true
            if let at = found?.sources.firstIndex(where: { $0.settings == source.settings }) {
                found?.sources[at].sourceId = made.id
            }
            guard found?.sources.contains(where: { $0.sourceId == nil }) != true else { return }
            app.notice = Notice(words: String(localized: "Subscribed to \(source.title ?? address(source))."))
            done()
        }
    }

    /// What an address is asked for with.
    private func asked(_ url: String) async throws -> (ConnectorInfo, [String: String]) {
        let connector = try await connectorThatFinds()
        guard let field = connector.fields.first?.name else { throw Failure.unanswered(200) }
        return (connector, [field: url])
    }

    /// The kind of source that is found by an address: the API says which, and how it asks.
    private func connectorThatFinds() async throws -> ConnectorInfo {
        if let connector { return connector }
        guard let found = try await app.api.connectors().connectors.first(where: { $0.finds != nil })
        else { throw Failure.unanswered(200) }
        connector = found
        return found
    }

    private func work(_ what: Doing, _ work: @escaping () async throws -> Void) {
        guard doing == nil else { return }
        doing = what
        isTyping = false
        error = nil
        Task {
            defer { doing = nil }
            do { try await work() } catch is CancellationError {} catch {
                self.error = error.localizedDescription
            }
        }
    }

    /// The pictures begin with an address.
    private static var asked: String {
        #if DEBUG
            UserDefaults.standard.string(forKey: "subscribe") ?? ""
        #else
            ""
        #endif
    }
}

/// At the largest sizes the system runs a label's second line on under its icon, which breaks a name
/// in two. Here it stays under the first. At every other size the labels are the system's.
private struct NamesBesideIcons: ViewModifier {
    @Environment(\.dynamicTypeSize) private var size

    func body(content: Content) -> some View {
        if size.isAccessibilitySize {
            content.labelStyle(NameBesideIcon())
        } else {
            content
        }
    }
}

private struct NameBesideIcon: LabelStyle {
    /// From the line the words stand on to the middle of a capital.
    @ScaledMetric(relativeTo: .body) private var middle = 6
    @ScaledMetric(relativeTo: .footnote) private var width = 24

    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            configuration.icon
                .frame(minWidth: width)
                .alignmentGuide(.firstTextBaseline) { [middle] in
                    $0[VerticalAlignment.center] + middle
                }
            // The line under the row starts at the name, not at the letter in an icon.
            configuration.title.alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
        }
    }
}
