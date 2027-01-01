import AVFoundation
import MediaPlayer
import UIKit

/// What plays over a text: the item's own video or recording, or a video of YouTube in the text.
@Observable
final class Player {
    enum What: Equatable {
        case youtube(String)
        case video(URL)
        case audio(URL)

        init?(_ player: ItemPlayer) {
            switch player.kind {
            case "youtube":
                guard let video = player.videoId else { return nil }
                self = .youtube(video)
            case "video", "audio":
                guard let address = player.src, let url = URL(string: address) else { return nil }
                self = player.kind == "audio" ? .audio(url) : .video(url)
            default: return nil
            }
        }

        /// Where its file is; none of what only its platform plays.
        var address: URL? {
            switch self {
            case .youtube: nil
            case .video(let url), .audio(let url): url
            }
        }
    }

    let what: What
    /// The address of a video in the text; nil for what the item itself is.
    let src: String?
    private(set) var at: Double
    private(set) var length = 0.0
    private(set) var isPlaying = false
    private(set) var failure: String?
    private(set) var speed: Double

    static let speeds = [0.8, 1, 1.2, 1.5, 1.75, 2]
    /// How often the place is kept while it plays; it is also kept when it stops.
    private static let keepsEvery = 10.0

    @ObservationIgnored let file: AVPlayer?
    /// Made when it is first played: nothing is asked of YouTube before (decision 1043).
    private(set) var tube: Tube?
    @ObservationIgnored private let own: OwnFile?
    @ObservationIgnored private let title: String
    @ObservationIgnored private let artist: String
    @ObservationIgnored private let onPlace: (_ at: Double, _ length: Double) -> Void
    /// Another page takes it over when a recording is come back to.
    @ObservationIgnored var onStart: () -> Void
    @ObservationIgnored private var interruption: (any NSObjectProtocol)?
    @ObservationIgnored private var wasInterrupted = false
    /// Where to go once it can: the place it was left at, or what was pressed before it was ready.
    @ObservationIgnored private var wanted: Double?
    @ObservationIgnored private var observer: Any?
    /// Moves the system is still making: until then it says where it was before.
    @ObservationIgnored private var jumps = 0
    @ObservationIgnored private var kept = Date.now
    @ObservationIgnored private var hasControls = false
    @ObservationIgnored private var targets: [(MPRemoteCommand, Any)] = []
    /// The one the lock screen is about.
    private static weak var shown: Player?

    /// `own` is the request for a file the library keeps, with the member's session. `onPlace` is
    /// told where it is now and then, and `onStart` that it began, so nothing else goes on.
    init(
        _ what: What, src: String? = nil, own: URLRequest? = nil, title: String, artist: String,
        from: Double = 0, starts: Bool = false,
        onPlace: @escaping (_ at: Double, _ length: Double) -> Void = { _, _ in },
        onStart: @escaping () -> Void = {}
    ) {
        self.what = what
        self.src = src
        self.title = title
        self.artist = artist
        self.onPlace = onPlace
        self.onStart = onStart
        let chosen = UserDefaults.standard.double(forKey: "playback-speed")
        speed = Self.speeds.contains(chosen) ? chosen : 1
        at = from
        switch what {
        case .youtube:
            file = nil
            self.own = nil
        case .video(let url), .audio(let url):
            let own = own.map { OwnFile($0) }
            self.own = own
            file = AVPlayer(playerItem: AVPlayerItem(asset: own?.asset() ?? AVURLAsset(url: url)))
            wanted = from > 0 ? from : nil
        }
        guard let file else {
            if starts { play() }
            return
        }
        file.defaultRate = Float(speed)
        observer = file.addPeriodicTimeObserver(
            forInterval: CMTime(seconds: 0.5, preferredTimescale: 600), queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.look() }
        }
        Task { [weak self] in
            // The system says it by itself only to who watches in its old way.
            while let status = self?.file?.currentItem?.status, status == .unknown {
                guard (try? await Task.sleep(for: .milliseconds(200))) != nil else { return }
            }
            self?.opened()
        }
        if starts { play() }
    }

    private func opened() {
        guard let file, let item = file.currentItem else { return }
        guard item.status == .readyToPlay else {
            isPlaying = false
            failure = "This cannot be played now. It may need a connection."
            return
        }
        if item.duration.isNumeric { length = item.duration.seconds }
        if let wanted, length == 0 || wanted < length - 1 { jump(to: wanted) }
        wanted = nil
    }

    // MARK: The moves

    func play() {
        switch what {
        case .youtube(let video):
            if let tube {
                tube.command("playVideo")
            } else {
                let tube = Tube(video: video, from: at)
                tube.onSaid = { [weak self] in self?.heard($0) }
                self.tube = tube
            }
        case .video, .audio:
            guard failure == nil, let file else { return }
            let session = AVAudioSession.sharedInstance()
            // Heard with the phone on silent, and with its screen locked.
            try? session.setCategory(.playback, mode: isRecording ? .spokenAudio : .moviePlayback)
            try? session.setActive(true)
            if length > 0, at >= length - 0.5 { jump(to: 0) }
            file.play()
            takeControls()
        }
    }

    func pause() {
        file?.pause()
        tube?.command("pauseVideo")
    }

    func toggle() { if isPlaying { pause() } else { play() } }

    /// Goes to a second of it and plays from there: a line of the transcript was pressed.
    func play(from second: Double) {
        go(to: second)
        play()
    }

    func go(to second: Double) {
        let second = max(0, length > 0 ? min(second, length) : second)
        at = second
        if case .youtube = what {
            // One not made yet starts there.
            guard let tube else { return }
            if tube.isHeard { tube.command("seekTo", [second, true]) } else { wanted = second }
        } else if file?.currentItem?.status == .readyToPlay {
            jump(to: second)
        } else {
            wanted = second
        }
    }

    func play(at speed: Double) {
        self.speed = speed
        UserDefaults.standard.set(speed, forKey: "playback-speed")
        file?.defaultRate = Float(speed)
        if isPlaying { file?.rate = Float(speed) }
        showOnLockScreen()
    }

    func skip(_ seconds: Double) { go(to: at + seconds) }

    /// The screen it was on was left: what plays ends, and its place is kept. `another` begins in its
    /// place, and has the sound already.
    func stop(another: Bool = false) {
        if at > 0, length > 0, isPlaying { onPlace(at, length) }
        isPlaying = false
        pause()
        tube?.onSaid = { _ in }
        if let observer { file?.removeTimeObserver(observer) }
        observer = nil
        file?.replaceCurrentItem(with: nil)
        giveBackControls()
        if file != nil, !another {
            try? AVAudioSession.sharedInstance().setActive(
                false, options: .notifyOthersOnDeactivation)
        }
    }

    /// The picture on screen, of a video the app itself plays. YouTube's is not the app's to read.
    func frame() async -> NewCapture.Picture? {
        guard case .video = what, let file, let asset = file.currentItem?.asset else { return nil }
        let maker = AVAssetImageGenerator(asset: asset)
        maker.appliesPreferredTrackTransform = true
        maker.requestedTimeToleranceBefore = .zero
        maker.requestedTimeToleranceAfter = .zero
        maker.maximumSize = CGSize(width: 1920, height: 1920)
        let time = file.currentTime()
        // It gives no picture once it is gone.
        defer { withExtendedLifetime(maker) {} }
        let picture: Data? = await withCheckedContinuation { answer in
            maker.generateCGImageAsynchronously(for: time) { @Sendable image, _, _ in
                answer.resume(
                    returning: image.flatMap { UIImage(cgImage: $0).jpegData(compressionQuality: 0.85) })
            }
        }
        return picture.map { NewCapture.Picture(mediaType: "image/jpeg", data: $0.base64EncodedString()) }
    }

    var isRecording: Bool { if case .audio = what { true } else { false } }

    // MARK: Where it is

    private func jump(to second: Double) {
        at = second
        jumps += 1
        file?.seek(
            to: CMTime(seconds: second, preferredTimescale: 600), toleranceBefore: .zero,
            toleranceAfter: .zero
        ) { @Sendable [weak self] _ in
            Task { @MainActor [weak self] in self?.jumps -= 1 }
        }
        showOnLockScreen()
    }

    private func look() {
        guard let file, let item = file.currentItem else { return }
        if item.status == .failed {
            failure = "This cannot be played now. It may need a connection."
        }
        if item.duration.isNumeric { length = item.duration.seconds }
        let now = file.currentTime().seconds
        // On its way to where it was left it is still at the start, which is no place to keep.
        if wanted == nil, jumps == 0, now.isFinite { at = now }
        found(playing: file.timeControlStatus != .paused)
    }

    private func heard(_ said: Tube.Said) {
        if let length = said.length, length > 0 { self.length = length }
        // Before it plays, it says that it is at the start.
        if let at = said.at, at > 0 || isPlaying { self.at = at }
        found(playing: said.isPlaying ?? isPlaying)
        if let second = wanted {
            wanted = nil
            tube?.command("seekTo", [second, true])
            tube?.command("playVideo")
        }
    }

    private func found(playing: Bool) {
        let changed = playing != isPlaying
        isPlaying = playing
        if changed {
            showOnLockScreen()
            if playing {
                kept = .now
                onStart()
            }
        }
        guard length > 0, playing ? Date.now.timeIntervalSince(kept) >= Self.keepsEvery : changed
        else { return }
        kept = .now
        onPlace(at, length)
    }

    // MARK: The lock screen and headphones, for a recording. The system does it for a video.

    private func takeControls() {
        guard isRecording else { return }
        Self.shown = self
        guard !hasControls else { return }
        hasControls = true
        let center = MPRemoteCommandCenter.shared()
        center.skipBackwardCommand.preferredIntervals = [15]
        center.skipForwardCommand.preferredIntervals = [30]
        on(center.playCommand) { player, _ in player.play() }
        on(center.pauseCommand) { player, _ in player.pause() }
        on(center.togglePlayPauseCommand) { player, _ in player.toggle() }
        on(center.skipBackwardCommand) { player, _ in player.skip(-15) }
        on(center.skipForwardCommand) { player, _ in player.skip(30) }
        on(center.changePlaybackPositionCommand) { player, second in player.go(to: second) }
        goOnAfterCalls()
        showOnLockScreen()
    }

    /// A call or an alarm pauses it, and it goes on when the system says that it may.
    private func goOnAfterCalls() {
        interruption = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
        ) { @Sendable [weak self] note in
            let type = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt ?? 0
            let options = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            let begins = type == AVAudioSession.InterruptionType.began.rawValue
            let mayGoOn = AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume)
            Task { @MainActor [weak self] in self?.interrupted(begins: begins, mayGoOn: mayGoOn) }
        }
    }

    private func interrupted(begins: Bool, mayGoOn: Bool) {
        // One the member had paused before stays so.
        if begins { wasInterrupted = isPlaying } else if wasInterrupted, mayGoOn { play() }
        if !begins { wasInterrupted = false }
    }

    private func on(
        _ command: MPRemoteCommand, _ move: @escaping @MainActor @Sendable (Player, Double) -> Void
    ) {
        let target = command.addTarget { @Sendable [weak self] event in
            let second = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime ?? 0
            Task { @MainActor [weak self] in
                if let self { move(self, second) }
            }
            return .success
        }
        targets.append((command, target))
    }

    private func giveBackControls() {
        guard hasControls else { return }
        hasControls = false
        if let interruption { NotificationCenter.default.removeObserver(interruption) }
        interruption = nil
        // Only its own: what begins in its place has taken the controls already.
        for (command, target) in targets { command.removeTarget(target) }
        targets = []
        guard Self.shown === self else { return }
        Self.shown = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    private func showOnLockScreen() {
        guard hasControls, Self.shown === self else { return }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: title,
            MPMediaItemPropertyArtist: artist,
            MPMediaItemPropertyPlaybackDuration: length,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: at,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? speed : 0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: speed,
        ]
    }
}

/// "3:07", or "1:02:09" of an hour and more.
func clock(_ seconds: Double) -> String {
    let whole = max(0, Int(seconds.isFinite ? seconds : 0))
    let (hours, minutes, rest) = (whole / 3600, whole / 60 % 60, whole % 60)
    let end = "\(minutes < 10 && hours > 0 ? "0" : "")\(minutes):\(rest < 10 ? "0" : "")\(rest)"
    return hours > 0 ? "\(hours):\(end)" : end
}
