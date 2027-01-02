import Foundation

/// A sentence the API wrote, in the language of the app: a failure, a line of the activity log, a
/// button of a card. The API says them in English, and `Heard.xcstrings` is to hold those the web
/// app knows too, with what differs in braces (decision 1923). One it does not hold is shown as it
/// came, and until the translations are here (#1229) that is every one.
nonisolated func heard(_ sentence: String) -> String { Heard.shared.said(sentence) }

nonisolated struct Heard: Sendable {
    static let shared = Heard(
        words: Bundle.main.url(forResource: "Heard", withExtension: "strings")
            .flatMap { try? Data(contentsOf: $0) }
            .flatMap {
                try? PropertyListSerialization.propertyList(from: $0, format: nil) as? [String: String]
            }
            ?? [:])

    private struct Shape: Sendable {
        /// The words between what differs, the first and the last of them at the ends of the sentence.
        var parts: [String]
        var names: [String]
        var key: String
    }

    private let words: [String: String]
    private let shapes: [Shape]

    private let pluralForm: @Sendable (Int) -> String

    /// The catalogue answers what the form of a number is called in the app's language.
    init(
        words: [String: String],
        pluralForm: @escaping @Sendable (Int) -> String = { String(localized: "Plural form \($0)") }
    ) {
        self.words = words
        self.pluralForm = pluralForm
        // The one with the most words of its own first, so none is taken for a looser one.
        // Not the forms of a sentence, which `form` finds by its key.
        shapes = words.keys.filter { !$0.contains(/@(zero|one|two|few|many)?$/) }.compactMap(Self.shape)
            .sorted { ($0.parts.joined().count, $0.key) > ($1.parts.joined().count, $1.key) }
    }

    func said(_ sentence: String) -> String {
        if words.isEmpty { return sentence }
        if let known = words[sentence] { return known }
        for shape in shapes {
            guard let values = Self.values(of: sentence, in: shape.parts) else { continue }
            var said = words[form(of: shape, values) ?? shape.key] ?? words[shape.key] ?? sentence
            // In one pass from the end, so a value that looks like a name in braces stays as it is.
            let found = said.matches(of: /\{(\w+)\}/)
            for match in found.reversed() {
                guard let at = shape.names.firstIndex(of: String(match.output.1)) else { continue }
                said.replaceSubrange(match.range, with: words[values[at]] ?? values[at])
            }
            return said
        }
        return sentence
    }

    /// The key of the sentence for the number in it, in a language where one is not written as two are.
    /// The list names the value it goes by under `<key>@`, and has the sentence of each form under
    /// `<key>@few` and its like.
    private func form(of shape: Shape, _ values: [String]) -> String? {
        guard let by = words[shape.key + "@"], let at = shape.names.firstIndex(of: by),
            let number = Int(values[at])
        else { return nil }
        return "\(shape.key)@\(pluralForm(number))"
    }

    private static func shape(_ key: String) -> Shape? {
        let found = key.matches(of: /\{(\w+)\}/)
        guard !found.isEmpty else { return nil }
        var parts: [String] = []
        var at = key.startIndex
        for match in found {
            parts.append(String(key[at..<match.range.lowerBound]))
            at = match.range.upperBound
        }
        parts.append(String(key[at...]))
        // With hardly a word of its own it would be found in anything.
        guard parts.joined().count >= 7 else { return nil }
        return Shape(parts: parts, names: found.map { String($0.output.1) }, key: key)
    }

    /// What stands between the parts, or nil where the sentence is another one.
    private static func values(of sentence: String, in parts: [String]) -> [String]? {
        guard let first = parts.first, let last = parts.last, sentence.hasPrefix(first) else { return nil }
        var rest = sentence.dropFirst(first.count)
        var values: [String] = []
        for part in parts.dropFirst().dropLast() {
            guard let next = rest.dropFirst().range(of: part) else { return nil }
            values.append(String(rest[..<next.lowerBound]))
            rest = rest[next.upperBound...]
        }
        guard rest.count > last.count, rest.hasSuffix(last) else { return nil }
        values.append(String(rest.dropLast(last.count)))
        return values
    }
}
