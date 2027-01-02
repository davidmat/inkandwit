import SwiftUI

/// Keeps a recording on this iPhone, stops that, or lets it go: in a row's menu and in its page's.
struct KeepButton: View {
    let item: Item
    @Environment(AppModel.self) private var app

    var body: some View {
        if item.type == .audio, item.status == .ready {
            switch app.library.recordings.states[item.id] {
            case nil:
                Button("Keep on this \(ThisDevice.name)", systemImage: "arrow.down.circle") { keep() }
            case .coming:
                Button("Stop the download", systemImage: "stop.circle") {
                    app.library.recordings.remove(item.id)
                }
            case .kept:
                Button(
                    "Remove from this \(ThisDevice.name)",
                    systemImage: ThisDevice.isPad ? "minus.circle" : "iphone.slash"
                ) {
                    app.library.recordings.remove(item.id)
                }
            }
        }
    }

    private func keep() {
        if app.library.isSparing {
            app.notice = Notice(words: String(localized: "It is kept once Low Data Mode is off."))
        }
        Task {
            do { try await app.library.keepRecording(item) } catch { app.say(error) }
        }
    }
}

extension Item {
    /// The same three, for a key.
    func keeping(_ app: AppModel) -> Keys.Act? {
        guard type == .audio, status == .ready else { return nil }
        let recordings = app.library.recordings
        let words: String? =
            switch recordings.states[id] {
            case nil: nil
            case .coming: String(localized: "Stop the Download")
            case .kept: String(localized: "Remove from This \(ThisDevice.name)")
            }
        return Keys.Act(words: words) {
            if words != nil { return recordings.remove(id) }
            Task { do { try await app.library.keepRecording(self) } catch { app.say(error) } }
        }
    }
}

/// On a row: a recording is on its way to this iPhone, or is here.
struct KeptSign: View {
    let item: Item
    @Environment(AppModel.self) private var app

    var body: some View {
        if item.type == .audio, let state = app.library.recordings.states[item.id] {
            switch state {
            case .coming(let part):
                HStack(spacing: 6) {
                    Image(systemName: "arrow.down.circle")
                    Text(
                        part.map { $0.formatted(.percent.precision(.fractionLength(0))) }
                            ?? String(localized: "Waiting")
                    )
                    .monospacedDigit()
                }
                .font(.meta)
                .foregroundStyle(Ink.inkMuted)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(
                    part.map {
                        String(
                            localized: "Downloading, \($0.formatted(.percent.precision(.fractionLength(0))))")
                    } ?? String(localized: "Waiting to download"))
            case .kept:
                Image(systemName: "arrow.down.circle.fill")
                    .font(.meta)
                    .foregroundStyle(Ink.inkMuted)
                    .accessibilityLabel("On this \(ThisDevice.name)")
            }
        }
    }
}

/// The recordings kept on this iPhone, with what each takes: a part of the page that says what the
/// phone keeps (#727). Nothing when there is none.
struct KeptRecordings: View {
    @Environment(AppModel.self) private var app
    @State private var isAsking = false

    private struct Row: Identifiable {
        var id: String
        var name: String
        var bytes: Int
    }

    private var rows: [Row] {
        app.library.recordings.states.compactMap { id, state in
            guard case .kept(let bytes) = state, let item = app.library.kept.item(id) else {
                return nil
            }
            return Row(id: id, name: item.name, bytes: bytes)
        }
        .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    var body: some View {
        let rows = rows
        if !rows.isEmpty {
            Section {
                ForEach(rows) { row in
                    LabeledContent(row.name, value: Self.size(row.bytes))
                        .swipeActions {
                            Button("Remove", role: .destructive) {
                                app.library.recordings.remove(row.id)
                            }
                        }
                }
                Button("Remove all recordings", role: .destructive) { isAsking = true }
                    .confirmationDialog(
                        "Remove the recordings you kept?", isPresented: $isAsking,
                        titleVisibility: .visible
                    ) {
                        Button("Remove all recordings", role: .destructive) {
                            for row in rows { app.library.recordings.remove(row.id) }
                        }
                    } message: {
                        Text("Without a connection you cannot play them until you keep them again.")
                    }
            } header: {
                GroupName(String(localized: "Recordings you kept"))
            } footer: {
                Text("\(Self.size(app.library.recordings.size)) of \(Self.size(Recordings.room)) at most.")
                    .groupWords()
            }
        }
    }

    private static func size(_ bytes: Int) -> String {
        Int64(bytes).formatted(.byteCount(style: .file))
    }
}
