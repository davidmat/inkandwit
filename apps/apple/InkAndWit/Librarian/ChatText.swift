import SwiftUI

/// What the Librarian writes in Chat, as the models write it: short paragraphs, lists, **bold**,
/// *emphasis* and `code`, with headings read as bold lines (`ChatText` in the web app). It is drawn
/// as text, never as a page, and a link in it leads nowhere.
struct ChatText: View {
    let lines: [Line]

    init(_ text: String) { lines = Self.lines(of: text) }

    struct Line: Equatable {
        enum Kind: Equatable { case words, heading, item(String) }
        var kind: Kind
        var words: String
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                switch line.kind {
                case .words: Text(Self.styled(line.words))
                case .heading: Text(Self.styled(line.words)).font(Self.strong)
                case .item(let mark):
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(mark)
                        Text(Self.styled(line.words))
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
        .font(.prose)
        .foregroundStyle(Ink.inkReading)
        .textSelection(.enabled)
    }

    /// The words alone, to copy: without the marks of a model's writing.
    static func plain(_ text: String) -> String {
        lines(of: text).map { line in
            let words = String(styled(line.words).characters)
            if case .item(let mark) = line.kind { return "\(mark) \(words)" }
            return words
        }
        .joined(separator: "\n")
    }

    private static let strong = Font.prose.weight(.semibold)

    /// The marks that say where a claim is from are listed under the answer, not in its words.
    static func lines(of text: String) -> [Line] {
        let words = text.replacing(/\s*\[(item|highlight|page):[A-Za-z0-9\-]+\]/, with: "")
        var found: [Line] = []
        for raw in words.split(whereSeparator: \.isNewline) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty { continue }
            if let match = line.prefixMatch(of: /[-*•]\s+/) {
                found.append(Line(kind: .item("•"), words: String(line[match.range.upperBound...])))
            } else if let match = line.prefixMatch(of: /(\d+)[.)]\s+/) {
                found.append(
                    Line(
                        kind: .item("\(match.output.1)."),
                        words: String(line[match.range.upperBound...])))
            } else if let match = line.prefixMatch(of: /#{1,6}\s+/) {
                found.append(Line(kind: .heading, words: String(line[match.range.upperBound...])))
            } else if raw.hasPrefix("  "), let last = found.last, case .item = last.kind {
                // An item of a list goes on, on its next line.
                found[found.count - 1].words += " \(line)"
            } else {
                found.append(Line(kind: .words, words: line))
            }
        }
        return found
    }

    static func styled(_ words: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .inlineOnlyPreservingWhitespace,
            failurePolicy: .returnPartiallyParsedIfPossible)
        guard var text = try? AttributedString(markdown: words, options: options) else {
            return AttributedString(words)
        }
        for run in text.runs {
            // An address a model wrote is not one to press.
            if run.link != nil { text[run.range].link = nil }
            if run.inlinePresentationIntent?.contains(.stronglyEmphasized) == true {
                text[run.range].font = strong
            } else if run.inlinePresentationIntent?.contains(.emphasized) == true {
                text[run.range].font = Font.quote
            }
        }
        return text
    }
}
