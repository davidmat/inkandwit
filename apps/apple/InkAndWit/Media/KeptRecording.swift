import SwiftUI

/// Keeps a recording on this iPhone, stops that, or lets it go: in a row's menu and in its page's.
struct KeepButton: View {
    let item: Item
    @Environment(AppModel.self) private var app

    var body: some View {
        if item.type == .audio, item.status == .ready {
            switch app.library.recordings.states[item.id] {
            case nil:
                Button("Keep on this iPhone", systemImage: "arrow.down.circle") { keep() }
            case .coming:
                Button("Stop the download", systemImage: "stop.circle") {
                    app.library.recordings.remove(item.id)
                }
            case .kept:
                Button("Remove from this iPhone", systemImage: "iphone.slash") {
                    app.library.recordings.remove(item.id)
                }
            }
        }
    }

    private func keep() {
        if app.library.isSparing {
            app.notice = Notice(words: "It is kept once Low Data Mode is off.")
        }
        Task {
            do { try await app.library.keepRecording(item) } catch { app.say(error) }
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
                    Text(part.map { $0.formatted(.percent.precision(.fractionLength(0))) } ?? "Waiting")
                        .monospacedDigit()
                }
                .font(.meta)
                .foregroundStyle(Ink.inkMuted)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(
                    part.map { "Downloading, \(Int($0 * 100)) percent" } ?? "Waiting to download")
            case .kept:
                Image(systemName: "arrow.down.circle.fill")
                    .font(.meta)
                    .foregroundStyle(Ink.inkMuted)
                    .accessibilityLabel("On this iPhone")
            }
        }
    }
}
