import Foundation

/// A paragraph as a voice says it, with where it stands in the text (`Passage` in reader/spoken.ts).
nonisolated struct SpokenPart: Codable, Equatable, Sendable {
    var start: Int
    var end: Int
    var words: String
}

/// A text to be listened to: its paragraphs, and about how long each takes.
nonisolated struct SpokenText: Equatable, Sendable {
    /// What a voice says in a second at its own speed: how long a text takes is only about right.
    static let pace = 15.0

    let passages: [SpokenPart]
    /// When each begins, and after the last one when all of it ends, in seconds.
    private let starts: [Double]

    init(_ passages: [SpokenPart]) {
        self.passages = passages
        starts = passages.reduce(into: [0]) { starts, passage in
            starts.append((starts.last ?? 0) + Double(passage.words.utf16.count) / Self.pace)
        }
    }

    var length: Double { starts.last ?? 0 }
    /// Where the text ends.
    var end: Int { passages.last?.end ?? 0 }

    /// The second at which a paragraph was said as far as this, in UTF-16 units of its words.
    func second(of index: Int, reached: Int = 0) -> Double {
        guard passages.indices.contains(index) else { return length }
        return min(starts[index] + Double(reached) / Self.pace, starts[index + 1])
    }

    /// The paragraph that is said at a second.
    func passage(at second: Double) -> Int {
        max(0, min(passages.count - 1, (starts.lastIndex { $0 <= second } ?? 0)))
    }

    /// The paragraph that stands at a place of the text, or the first after it. Past the end it
    /// begins again.
    func passage(from offset: Int) -> Int {
        passages.firstIndex { $0.end > offset || $0.start >= offset } ?? 0
    }

    /// How much of the text was heard before a paragraph, as the place in it is kept.
    func fraction(of index: Int) -> Double {
        guard end > 0, passages.indices.contains(index) else { return 1 }
        return Double(passages[index].start) / Double(end)
    }
}

/// A voice the phone has.
nonisolated struct Voice: Equatable, Sendable {
    var id: String
    /// As "en-GB".
    var language: String
    /// Better is higher: what comes with the phone is 1.
    var quality: Int

    private static func base(_ language: String) -> String {
        language.split(whereSeparator: { "-_".contains($0) }).first.map { $0.lowercased() } ?? ""
    }

    /// The voice for a text in a language: of the region the text names or the member's own, then the
    /// best there is, and of equals the one the system takes itself. Nil when the phone has none.
    static func best(
        for language: String, of voices: [Voice], preferred: [String], own: (String) -> String?
    ) -> Voice? {
        let fitting = voices.filter { base($0.language) == base(language) }
        guard !fitting.isEmpty else { return nil }
        let regions = [language] + preferred.filter { base($0) == base(language) }
        let region = regions.lazy
            .map { region in fitting.filter { $0.language.lowercased() == region.lowercased() } }
            .first { !$0.isEmpty }
        let found = region ?? fitting
        let best = found.map(\.quality).max() ?? 0
        let equals = found.filter { $0.quality == best }
        let usual = equals.first.flatMap { own($0.language) }
        return equals.first { $0.id == usual } ?? equals.first
    }
}

/// The address of the first picture of a text, as the text has it. Nothing of a drawing, which is no
/// picture to a lock screen.
nonisolated func firstPicture(in content: Data) -> String? {
    struct Text: Decodable { var blocks: [Block] }
    struct Block: Decodable {
        var type: String
        var src: String?
        var poster: String?
    }
    let blocks = (try? JSONDecoder().decode(Text.self, from: content))?.blocks ?? []
    return blocks.lazy
        .compactMap { $0.type == "image" ? $0.src : $0.type == "video" ? $0.poster : nil }
        .first { !$0.hasPrefix("data:image/svg") }
}
