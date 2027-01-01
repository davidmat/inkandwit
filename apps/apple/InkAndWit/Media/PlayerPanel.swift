import AVKit
import SwiftUI

/// What plays, above the text it belongs to, with what can be done with it.
struct PlayerPanel: View {
    let player: Player
    /// Keeps the moment on screen, of a video in the library.
    var capture: (() -> Void)?
    var close: (() -> Void)?

    @Environment(\.verticalSizeClass) private var height

    var body: some View {
        VStack(spacing: 0) {
            screen
            if let failure = player.failure {
                Text(failure).font(.meta).foregroundStyle(Ink.danger).padding(.top, 10)
            }
            if capture != nil || close != nil { moves }
        }
        .frame(maxWidth: .infinity)
        .background(Ink.paper)
        .overlay(alignment: .bottom) { Ink.hairline.color.frame(height: 1) }
    }

    @ViewBuilder private var screen: some View {
        switch player.what {
        case .youtube(let video):
            if let tube = player.tube { sized(TubeView(tube: tube)) } else { sized(still(of: video)) }
        case .video:
            if let file = player.file { sized(VideoPlayer(player: file)) }
        case .audio: RecordingControls(player: player)
        }
    }

    private func still(of video: String) -> some View {
        Button(action: player.play) {
            Color.black
                .overlay {
                    AsyncImage(url: Tube.still(of: video)) { picture in
                        picture.resizable().scaledToFill()
                    } placeholder: {
                        Color.black
                    }
                }
                .clipped()
                .overlay {
                    Image(systemName: "play.circle.fill")
                        .font(.system(size: 64))
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(.white, .black.opacity(0.7))
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Play the video")
    }

    /// YouTube asks for 200 points at least, on a phone on its side too.
    private func sized(_ video: some View) -> some View {
        video.aspectRatio(16 / 9, contentMode: .fit)
            .frame(maxHeight: height == .compact ? 208 : nil)
            .frame(maxWidth: .infinity)
            // Not up into the bar, where the clock and the buttons would be black on black.
            .background(Color.black, ignoresSafeAreaEdges: [])
    }

    private var moves: some View {
        HStack {
            if let capture {
                Button("Capture this moment", systemImage: "camera.viewfinder", action: capture)
            }
            Spacer()
            if let close { Button("Close the video", action: close) }
        }
        .buttonStyle(QuietButton())
        .padding(.horizontal, Theme.margin)
    }
}

private struct TubeView: UIViewRepresentable {
    let tube: Tube

    func makeUIView(context: Context) -> UIView { tube.view }
    func updateUIView(_ view: UIView, context: Context) {}
}

/// A recording: where it is, back 15 seconds, on 30, and its speed, as the web app has them
/// (decision 852).
private struct RecordingControls: View {
    let player: Player
    /// Where the finger holds it, until it lets go.
    @State private var held: Double?

    var body: some View {
        let at = held ?? player.at
        VStack(spacing: 2) {
            Slider(
                value: Binding(get: { min(at, end) }, set: { held = $0 }), in: 0...end
            ) {
                Text("Where it is")
            } onEditingChanged: { isHeld in
                guard !isHeld, let second = held else { return }
                held = nil
                player.go(to: second)
            }
            .accessibilityValue("\(clock(at)) of \(clock(player.length))")
            .disabled(player.length == 0)
            HStack {
                Text(clock(at))
                Spacer()
                Text(player.length > 0 ? "−\(clock(player.length - at))" : "")
            }
            .font(.meta)
            .monospacedDigit()
            .foregroundStyle(Ink.inkMuted)
            HStack {
                speed.frame(width: 64, alignment: .leading)
                Spacer()
                button("Back 15 seconds", "gobackward.15", size: 24) { player.skip(-15) }
                Spacer()
                button(
                    player.isPlaying ? "Pause" : "Play",
                    player.isPlaying ? "pause.circle.fill" : "play.circle.fill", size: 48
                ) { player.toggle() }
                Spacer()
                button("On 30 seconds", "goforward.30", size: 24) { player.skip(30) }
                Spacer()
                Color.clear.frame(width: 64, height: 1)
            }
            .disabled(player.failure != nil)
        }
        .padding(.horizontal, Theme.margin)
        .padding(.vertical, 8)
        .tint(Ink.ink.color)
    }

    private var end: Double { max(player.length, 1) }

    private var speed: some View {
        Menu {
            ForEach(Player.speeds, id: \.self) { speed in
                Button(Self.words(speed)) { player.play(at: speed) }
            }
        } label: {
            Text(Self.words(player.speed)).font(.label).foregroundStyle(Ink.ink)
                .frame(minWidth: 44, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Speed, \(Self.words(player.speed))")
    }

    private static func words(_ speed: Double) -> String { "\(speed.formatted())×" }

    private func button(
        _ words: String, _ symbol: String, size: CGFloat, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: size))
                .foregroundStyle(Ink.ink)
                .frame(minWidth: 48, minHeight: 48)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(words)
    }
}
