import SwiftUI

/// A recording that goes on playing after its page was left (decision 1331).
struct Listening {
    var item: Item
    var player: Player

    /// Whether the system has a bar for it: before iOS 26.1 that bar cannot be taken away again, so
    /// there a recording ends with its page.
    static var isOffered: Bool {
        if #available(iOS 26.1, *) { true } else { false }
    }
}

extension View {
    /// The bar over the tab bar, while something is listened to.
    func listeningBar() -> some View { modifier(WithListeningBar()) }
}

private struct WithListeningBar: ViewModifier {
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        if #available(iOS 26.1, *) {
            content.tabViewBottomAccessory(isEnabled: app.listening != nil) {
                if let listening = app.listening { ListeningBar(listening: listening) }
            }
        } else {
            content
        }
    }
}

/// What plays, how much of it is left, and the ways to pause it, to go back to it and to end it.
private struct ListeningBar: View {
    let listening: Listening
    @Environment(AppModel.self) private var app

    private var player: Player { listening.player }

    var body: some View {
        HStack(spacing: 0) {
            Button {
                Doorbell.shared.place = .item(listening.item.id)
            } label: {
                VStack(alignment: .leading, spacing: 0) {
                    Text(listening.item.name).font(.label.weight(.medium)).foregroundStyle(Ink.ink)
                    Text(left).font(.meta).monospacedDigit().foregroundStyle(Ink.inkMuted)
                }
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .accessibilityHint("Opens its page")
            sign(
                player.isPlaying ? "Pause" : "Play",
                player.isPlaying ? "pause.fill" : "play.fill", action: player.toggle)
            sign("Stop listening", "xmark") { app.endListening() }
        }
        .buttonStyle(.plain)
        .padding(.leading, Theme.margin)
        .padding(.trailing, 4)
    }

    private var left: String {
        player.length > 0 ? "\(clock(player.length - player.at)) left" : listening.item.place
    }

    private func sign(_ words: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).foregroundStyle(Ink.ink)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(words)
    }
}
