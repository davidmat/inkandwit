import SwiftUI

/// The subscriptions, by folder, with what is unread in each: one is chosen, unsubscribed from, or
/// another is subscribed to.
struct SourcesSheet: View {
    let model: PeriodicalsModel

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var leaving: SyncSource?
    @State private var isSubscribing = false

    var body: some View {
        NavigationStack {
            List {
                Group {
                    Section { pick(.all, "All sources", systemImage: "newspaper") }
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
                    } footer: {
                        Text("Names, folders and lists from another reader are in the web app.")
                            .font(.meta)
                    }
                }
                .raisedRows()
            }
            .font(.label)
            .foregroundStyle(Ink.ink)
            .onPaper()
            .navigationTitle("Sources")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Subscribe", systemImage: "plus") { isSubscribing = true }
                }
            }
            .navigationDestination(isPresented: $isSubscribing) { SubscribeView { dismiss() } }
            .alert(
                "Unsubscribe from \(leaving?.name ?? "")?",
                isPresented: Binding(get: { leaving != nil }, set: { if !$0 { leaving = nil } }),
                presenting: leaving
            ) { source in
                Button("Unsubscribe", role: .destructive) { unsubscribe(source) }
                Button("Cancel", role: .cancel) {}
            } message: { _ in
                Text("Its entries leave Periodicals. What you saved from it stays in your library.")
            }
        }
    }

    private func pick(_ scope: Kept.Scope, _ name: String, systemImage: String) -> some View {
        choice(scope) { Label(name, systemImage: systemImage) }
    }

    private func row(_ source: SyncSource) -> some View {
        choice(.source(source.id)) {
            VStack(alignment: .leading, spacing: 3) {
                Text(source.name)
                if source.status == .failing {
                    Text(source.error ?? "It could not be read the last time.")
                        .font(.meta).foregroundStyle(Ink.danger)
                } else if source.status == .pending {
                    Text("Being read…").font(.meta).foregroundStyle(Ink.inkMuted)
                }
            }
        }
        .swipeActions { leave(source) }
        .contextMenu {
            leave(source)
            if let url = source.siteUrl.flatMap({ URL(string: $0) }) {
                Link(destination: url) { Label("Open the site", systemImage: "safari") }
            }
        }
    }

    private func choice(_ scope: Kept.Scope, @ViewBuilder _ name: () -> some View) -> some View {
        let count = model.unread(in: scope)
        return Button {
            model.show(scope, all: model.showsAll, app.library.kept)
            dismiss()
        } label: {
            HStack {
                name()
                Spacer(minLength: 8)
                if count > 0 {
                    Text("\(count)").font(.meta).foregroundStyle(Ink.inkMuted)
                        .accessibilityLabel("\(count) unread")
                }
                if model.scope == scope { Image(systemName: "checkmark").font(.meta) }
            }
            .contentShape(Rectangle())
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
                app.notice = Notice(words: "Unsubscribed from \(source.name).")
            } catch {
                app.say(error)
            }
        }
    }
}

/// Subscribe: an address, what it leads to, and a choice of that. The API looks, and nothing is
/// subscribed to before the member chose.
struct SubscribeView: View {
    let done: () -> Void

    @Environment(AppModel.self) private var app
    @State private var text = SubscribeView.asked
    @State private var connector: ConnectorInfo?
    @State private var found: SourceDiscovery?
    @State private var isBusy = false
    @State private var error: String?
    @FocusState private var isTyping: Bool

    var body: some View {
        List {
            Group {
                Section {
                    TextField("A site or a feed", text: $text)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.search)
                        .focused($isTyping)
                        .onSubmit { look() }
                    Button(isBusy ? "Looking…" : "Look for feeds") { look() }
                        .disabled(isBusy || link(in: text) == nil)
                } footer: {
                    if let error { Text(error).font(.meta).foregroundStyle(Ink.danger) }
                }
                if let found {
                    Section {
                        ForEach(found.sources, id: \.settings) { row($0) }
                    } header: {
                        if !found.sources.isEmpty { Text("Found there").font(.meta) }
                    } footer: {
                        if found.sources.isEmpty {
                            Text(["Nothing to subscribe to was found there.", found.problem]
                                .compactMap { $0 }.joined(separator: " "))
                                .font(.meta)
                        }
                    }
                }
            }
            .raisedRows()
        }
        .font(.label)
        .foregroundStyle(Ink.ink)
        .onPaper()
        .navigationTitle("Subscribe")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            if text.isEmpty { isTyping = true } else { look() }
        }
        .onChange(of: text) { found = nil }
    }

    private func row(_ source: DiscoveredSource) -> some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(source.title ?? address(source))
                Text([source.detail, address(source)].compactMap { $0 }.joined(separator: " · "))
                    .font(.meta).foregroundStyle(Ink.inkMuted).lineLimit(2)
                if let latest = source.latest.first {
                    Text("Latest: \(latest.title)").font(.meta).foregroundStyle(Ink.inkMuted)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: 0)
            if source.sourceId != nil {
                Text("Subscribed").font(.meta).foregroundStyle(Ink.success)
            } else {
                Button("Subscribe") { subscribe(source) }
                    .buttonStyle(.borderedProminent)
                    .tint(Ink.action.color)
                    .foregroundStyle(Ink.onAction)
                    .disabled(isBusy)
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
        work {
            let connector = try await connectorThatFinds()
            guard let field = connector.fields.first?.name else { return }
            let answer = try await app.api.discover(connector.kind, [field: url])
            // The address was changed while the API looked.
            if link(in: text) == url { found = answer }
        }
    }

    private func subscribe(_ source: DiscoveredSource) {
        work {
            let connector = try await connectorThatFinds()
            try await app.library.subscribe(connector.kind, source.settings)
            app.notice = Notice(words: "Subscribed to \(source.title ?? address(source)).")
            done()
        }
    }

    /// The kind of source that is found by an address: the API says which, and how it asks.
    private func connectorThatFinds() async throws -> ConnectorInfo {
        if let connector { return connector }
        guard let found = try await app.api.connectors().connectors.first(where: { $0.finds != nil })
        else { throw Failure.unanswered(200) }
        connector = found
        return found
    }

    private func work(_ work: @escaping () async throws -> Void) {
        guard !isBusy else { return }
        isBusy = true
        isTyping = false
        error = nil
        Task {
            defer { isBusy = false }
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
