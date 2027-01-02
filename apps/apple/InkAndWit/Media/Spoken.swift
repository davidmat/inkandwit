import AVFoundation
import NaturalLanguage
import UIKit

/// Something that is listened to, on its page or in the bar: a recording, or a text a voice reads.
protocol Sound: AnyObject {
    var isPlaying: Bool { get }
    /// How much of it is left, in words.
    var left: String? { get }
    /// Told when it begins, so that nothing else goes on.
    var onStart: () -> Void { get set }
    /// What the lock screen shows beside its name.
    var picture: UIImage? { get set }
    func toggle()
    /// It ends. `another` begins in its place, and has the sound already.
    func stop(another: Bool)
}

/// What says words aloud: the system's voice, and a silent one in the tests.
protocol Speaker: AnyObject {
    /// A word is about to be said, this far into what was given with this number.
    var onWord: (_ number: Int, _ reached: Int) -> Void { get set }
    var onEnd: (_ number: Int) -> Void { get set }
    /// Says it after what was given before.
    func say(_ words: String, number: Int, voice: String, speed: Double)
    /// Ends at once, and forgets what was still to be said.
    func stop()
}

/// An item's text read by the phone's own voice (decision 1433): nothing of it leaves the phone. Its
/// place is that of reading, so the text opens where the voice stopped.
@Observable
final class Spoken: Sound {
    let text: SpokenText
    private(set) var index: Int
    private(set) var isPlaying = false
    private(set) var speed: Double
    /// About the second it is at, at the voice's own speed.
    private(set) var at = 0.0

    @ObservationIgnored private let voice: String
    @ObservationIgnored private let title: String
    @ObservationIgnored private let artist: String
    @ObservationIgnored private let speaker: any Speaker
    @ObservationIgnored private let onPlace: (_ offset: Int, _ fraction: Double) -> Void
    @ObservationIgnored var onStart: () -> Void
    @ObservationIgnored private let lockScreen = LockScreen()
    /// How far into the paragraph it is, to go on from there.
    @ObservationIgnored private var reached = 0
    /// What was given to the voice, by number: which paragraph, and how far into it that begins.
    @ObservationIgnored private var given: [Int: (index: Int, from: Int)] = [:]
    @ObservationIgnored private var number = 0

    init(
        _ text: SpokenText, from offset: Int, voice: String, title: String, artist: String,
        speaker: any Speaker = SystemSpeaker(),
        onPlace: @escaping (_ offset: Int, _ fraction: Double) -> Void,
        onStart: @escaping () -> Void = {}
    ) {
        self.text = text
        self.voice = voice
        self.title = title
        self.artist = artist
        self.speaker = speaker
        self.onPlace = onPlace
        self.onStart = onStart
        index = text.passage(from: offset)
        let chosen = UserDefaults.standard.double(forKey: "playback-speed")
        speed = Player.speeds.contains(chosen) ? chosen : 1
        at = text.second(of: index)
        speaker.onWord = { [weak self] in self?.heard($0, $1) }
        speaker.onEnd = { [weak self] in self?.ended($0) }
    }

    var length: Double { text.length }
    /// The paragraph that is read, or that is next.
    var passage: SpokenPart? { text.passages.indices.contains(index) ? text.passages[index] : nil }

    var left: String? {
        let minutes = Int(((length - at) / speed / 60).rounded(.up))
        return minutes > 1
            ? String(localized: "About \(minutes) minutes left") : String(localized: "About a minute left")
    }

    var picture: UIImage? {
        get { lockScreen.picture }
        set { lockScreen.picture = newValue }
    }

    // MARK: The moves

    func play() {
        guard !isPlaying, passage != nil else { return }
        onStart()
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio)
        try? session.setActive(true)
        isPlaying = true
        takeControls()
        speak()
        keepPlace()
    }

    func pause() {
        guard isPlaying else { return }
        isPlaying = false
        hush()
        show()
    }

    func toggle() { if isPlaying { pause() } else { play() } }

    /// Back to the start of the paragraph, or to the one before when it has only begun.
    func back() { go(to: text.second(of: index) + 3 < at ? index : index - 1) }

    func on() { go(to: index + 1) }

    func go(to passage: Int) {
        index = max(0, min(text.passages.count - 1, passage))
        reached = 0
        at = text.second(of: index)
        if isPlaying {
            hush()
            speak()
        }
        keepPlace()
        show()
    }

    func play(at speed: Double) {
        self.speed = speed
        UserDefaults.standard.set(speed, forKey: "playback-speed")
        if isPlaying {
            hush()
            speak()
        }
        show()
    }

    func stop(another: Bool = false) {
        isPlaying = false
        hush()
        lockScreen.giveBack()
        if !another {
            try? AVAudioSession.sharedInstance().setActive(
                false, options: .notifyOthersOnDeactivation)
        }
    }

    // MARK: What the voice says

    /// Gives the voice the rest of this paragraph and the one after it: with nothing more to say, the
    /// phone could put the app to sleep between the two while it is locked.
    private func speak() {
        give(index, from: reached)
        give(index + 1, from: 0)
    }

    private func give(_ index: Int, from: Int) {
        guard text.passages.indices.contains(index) else { return }
        let words = text.passages[index].words as NSString
        number += 1
        given[number] = (index, from)
        speaker.say(
            words.substring(from: min(from, words.length)), number: number, voice: voice,
            speed: speed)
    }

    private func hush() {
        // What it still tells of these is of no interest.
        given = [:]
        speaker.stop()
    }

    private func heard(_ number: Int, _ reached: Int) {
        guard let (index, from) = given[number], index == self.index else { return }
        self.reached = from + reached
        let now = text.second(of: index, reached: self.reached)
        // The screen is drawn again for each, so not for every word.
        if now - at >= 1 { at = now }
    }

    private func ended(_ number: Int) {
        guard let (index, _) = given.removeValue(forKey: number), index == self.index else { return }
        reached = 0
        if index + 1 < text.passages.count {
            self.index = index + 1
            at = text.second(of: self.index)
            give(self.index + 1, from: 0)
            keepPlace()
        } else {
            // Read to its end: the next time it begins again, as a text that was read does.
            isPlaying = false
            self.index = 0
            at = 0
            onPlace(text.end, 1)
        }
        show()
    }

    private func keepPlace() {
        if let passage { onPlace(passage.start, text.fraction(of: index)) }
    }

    // MARK: The lock screen and headphones

    private func takeControls() {
        lockScreen.take(.paragraphs, isPlaying: { [weak self] in self?.isPlaying == true }) {
            [weak self] move in
            guard let self else { return }
            switch move {
            case .play: play()
            case .pause: pause()
            case .toggle: toggle()
            case .back: back()
            case .on: on()
            case .go(let second): go(to: text.passage(at: second))
            }
        }
        show()
    }

    private func show() {
        lockScreen.show(
            .init(
                title: title, artist: artist, at: at, length: length, speed: speed,
                isPlaying: isPlaying))
    }
}

// MARK: The system's voices

/// The system's own voice.
final class SystemSpeaker: NSObject, Speaker {
    var onWord: (Int, Int) -> Void = { _, _ in }
    var onEnd: (Int) -> Void = { _ in }

    private let synthesizer = AVSpeechSynthesizer()

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func say(_ words: String, number: Int, voice: String, speed: Double) {
        let utterance = Numbered(words, number)
        utterance.voice = AVSpeechSynthesisVoice(identifier: voice)
        utterance.rate = Self.rate(speed)
        utterance.postUtteranceDelay = 0.3 / speed
        synthesizer.speak(utterance)
    }

    func stop() { synthesizer.stopSpeaking(at: .immediate) }

    /// The system's rates are no multiples of its usual one: how fast each speaks was measured on a
    /// Mac, with a voice that comes with the system.
    private static let measured: [(speed: Double, rate: Double)] = [
        (0.8, 0.35), (1, 0.5), (1.18, 0.53), (1.29, 0.55), (1.43, 0.57), (1.59, 0.6), (1.83, 0.65),
        (2.11, 0.7),
    ]

    static func rate(_ speed: Double) -> Float {
        guard let after = measured.firstIndex(where: { $0.speed >= speed }) else { return 0.7 }
        guard after > 0 else { return Float(measured[0].rate) }
        let (low, high) = (measured[after - 1], measured[after])
        let part = (speed - low.speed) / (high.speed - low.speed)
        return Float(low.rate + part * (high.rate - low.rate))
    }

    nonisolated private final class Numbered: AVSpeechUtterance {
        let number: Int

        init(_ words: String, _ number: Int) {
            self.number = number
            super.init(string: words)
        }

        required init?(coder: NSCoder) { nil }
    }
}

extension SystemSpeaker: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(
        _ synthesizer: AVSpeechSynthesizer, willSpeakRangeOfSpeechString range: NSRange,
        utterance: AVSpeechUtterance
    ) {
        guard let number = (utterance as? Numbered)?.number else { return }
        let reached = range.location
        Task { @MainActor in onWord(number, reached) }
    }

    nonisolated func speechSynthesizer(
        _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
    ) {
        guard let number = (utterance as? Numbered)?.number else { return }
        Task { @MainActor in onEnd(number) }
    }
}

extension Voice {
    /// The phone's voice for a text, whose language is told by its words when nothing else says it.
    static func ofPhone(for language: String?, words: String) -> Voice? {
        let language =
            language ?? NLLanguageRecognizer.dominantLanguage(for: String(words.prefix(2_000)))?.rawValue
            ?? "en"
        return best(
            for: language,
            of: AVSpeechSynthesisVoice.speechVoices()
                .filter { $0.voiceTraits.isDisjoint(with: [.isNoveltyVoice, .isPersonalVoice]) }
                .map {
                    Voice(id: $0.identifier, language: $0.language, quality: $0.quality.rawValue)
                },
            preferred: Locale.preferredLanguages,
            own: { AVSpeechSynthesisVoice(language: $0)?.identifier })
    }
}

// MARK: The reader's page

extension ReaderPage {
    /// What a voice says of the text that is open, and where on it the screen stands.
    func passages() async -> (text: SpokenText, at: Int)? {
        struct Found: Decodable {
            var passages: [SpokenPart]
            var at: Int
        }
        let answer = try? await view.callAsyncJavaScript(
            "return JSON.stringify(inkAndWit.passages())", contentWorld: .page)
        guard let said = answer as? String,
            let found = try? JSONDecoder().decode(Found.self, from: Data(said.utf8)),
            !found.passages.isEmpty
        else { return nil }
        return (SpokenText(found.passages), found.at)
    }

    /// Marks the paragraph that is read, and keeps it in sight.
    func reads(_ passage: SpokenPart?) {
        let place: [String: Any] = ["start": passage?.start ?? 0, "end": passage?.end ?? 0]
        Task {
            _ = try? await view.callAsyncJavaScript(
                "inkAndWit.reading(passage)", arguments: ["passage": place], contentWorld: .page)
        }
    }
}
