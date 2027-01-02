import AVFoundation
import MediaPlayer
import UIKit

/// The controls of the Lock Screen and of headphones, for what is listened to. One thing plays at a
/// time, and what played before gives back only what is its own: the next one may have begun.
final class LockScreen {
    enum Move {
        case play, pause, toggle
        /// Back or on by some seconds, or a paragraph where it is a text.
        case back, on
        case go(Double)
    }

    /// How what plays is moved through.
    enum Steps {
        case seconds(back: Double, on: Double)
        case paragraphs
    }

    private static weak var last: LockScreen?

    private var taken: [(command: MPRemoteCommand, target: Any)] = []
    private var watched: [any NSObjectProtocol] = []
    private var wasInterrupted = false
    var picture: UIImage? { didSet { if let shown { show(shown) } } }
    private var shown: Shown?

    struct Shown {
        var title: String
        var artist: String
        var at: Double
        var length: Double
        var speed: Double
        var isPlaying: Bool
    }

    var isTaken: Bool { !taken.isEmpty }

    /// `isPlaying` is asked when a call begins: one the member had paused before stays so.
    func take(
        _ steps: Steps, isPlaying: @escaping @MainActor @Sendable () -> Bool,
        _ move: @escaping @MainActor @Sendable (Move) -> Void
    ) {
        Self.last = self
        guard !isTaken else { return }
        let center = MPRemoteCommandCenter.shared()
        on(center.playCommand, move) { _ in .play }
        on(center.pauseCommand, move) { _ in .pause }
        on(center.togglePlayPauseCommand, move) { _ in .toggle }
        on(center.changePlaybackPositionCommand, move) { .go($0) }
        switch steps {
        case .seconds(let back, let on):
            center.skipBackwardCommand.preferredIntervals = [NSNumber(value: back)]
            center.skipForwardCommand.preferredIntervals = [NSNumber(value: on)]
            self.on(center.skipBackwardCommand, move) { _ in .back }
            self.on(center.skipForwardCommand, move) { _ in .on }
        case .paragraphs:
            on(center.previousTrackCommand, move) { _ in .back }
            on(center.nextTrackCommand, move) { _ in .on }
        }
        goOnAfterCalls(isPlaying, move)
    }

    func show(_ shown: Shown) {
        self.shown = shown
        guard isTaken, Self.last === self else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: shown.title,
            MPMediaItemPropertyArtist: shown.artist,
            MPMediaItemPropertyPlaybackDuration: shown.length,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: shown.at,
            MPNowPlayingInfoPropertyPlaybackRate: shown.isPlaying ? shown.speed : 0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: shown.speed,
        ]
        if let picture { info[MPMediaItemPropertyArtwork] = Self.artwork(picture) }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    func giveBack() {
        for (command, target) in taken { command.removeTarget(target) }
        taken = []
        for one in watched { NotificationCenter.default.removeObserver(one) }
        watched = []
        guard Self.last === self else { return }
        Self.last = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    /// The system asks for the picture on a thread of its own.
    nonisolated private static func artwork(_ picture: UIImage) -> MPMediaItemArtwork {
        MPMediaItemArtwork(boundsSize: picture.size) { @Sendable _ in picture }
    }

    private func on(
        _ command: MPRemoteCommand, _ move: @escaping @MainActor @Sendable (Move) -> Void,
        _ what: @escaping @Sendable (Double) -> Move
    ) {
        let target = command.addTarget { @Sendable event in
            let second = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime ?? 0
            Task { @MainActor in move(what(second)) }
            return .success
        }
        taken.append((command, target))
    }

    /// A call or an alarm pauses it, and it goes on when the system says that it may. Headphones that
    /// are pulled out pause it for good: nobody asked for it to be heard in the room.
    private func goOnAfterCalls(
        _ isPlaying: @escaping @MainActor @Sendable () -> Bool,
        _ move: @escaping @MainActor @Sendable (Move) -> Void
    ) {
        let center = NotificationCenter.default
        watched.append(
            center.addObserver(
                forName: AVAudioSession.didBecomeInactiveNotification, object: nil, queue: .main
            ) { @Sendable [weak self] note in
                let context =
                    note.userInfo?[AVAudioSession.deactivationContextKey]
                    as? AVAudioSession.DeactivationContext
                // The app lets go of the sound itself when it ends one.
                guard context?.source == .system else { return }
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    wasInterrupted = isPlaying()
                    move(.pause)
                }
            })
        watched.append(
            center.addObserver(
                forName: AVAudioSession.resumptionRecommendationNotification, object: nil, queue: .main
            ) { @Sendable [weak self] note in
                let context =
                    note.userInfo?[AVAudioSession.resumptionContextKey]
                    as? AVAudioSession.ResumptionContext
                let mayGoOn = context?.recommendation == .shouldResume
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    if wasInterrupted, mayGoOn { move(.play) }
                    wasInterrupted = false
                }
            })
        watched.append(
            center.addObserver(
                forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
            ) { @Sendable note in
                let reason = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt ?? 0
                guard reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
                else { return }
                Task { @MainActor in move(.pause) }
            })
    }
}
