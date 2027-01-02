import SwiftUI

/// What the Librarian writes in Chat, as the models write it: short paragraphs, lists, **bold**,
/// *emphasis*, `code` and simple tables, with headings read as bold lines (`ChatText` in the web app). It is drawn
/// as text, never as a page, and a link in it leads nowhere.
struct ChatText: View {
    let lines: [Line]

    /// One that is still being written is drawn without the marks it has only begun.
    init(_ text: String, isWriting: Bool = false) {
        lines = Self.lines(of: isWriting ? Self.settled(text) : text)
    }

    struct Line: Equatable {
        enum Kind: Equatable { case words, heading, quote, code, item(String), table([[String]]) }
        var kind: Kind
        /// Of a table nothing: its words are in its rows, the first of which names the columns.
        var words: String
        /// How deep an item of a list stands in another.
        var level = 0
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                switch line.kind {
                case .words: Text(Self.styled(line.words))
                case .heading:
                    Text(Self.styled(line.words)).font(Self.strong)
                        .accessibilityAddTraits(.isHeader)
                case .quote:
                    Text(Self.styled(line.words)).font(.quote)
                        .padding(.leading, 14)
                        .overlay(alignment: .leading) { Ink.inkMuted.color.frame(width: 2) }
                case .code: Text(line.words).font(.callout.monospaced())
                case .table(let rows): ChatTable(rows: rows).padding(.bottom, 10)
                case .item(let mark):
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(mark).monospacedDigit().foregroundStyle(Ink.inkMuted)
                        Text(Self.styled(line.words))
                    }
                    .padding(.leading, CGFloat(line.level) * 20)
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
            if line.kind == .code { return line.words }
            // Between tabs, which a note and a spreadsheet both take as columns.
            if case .table(let rows) = line.kind {
                return rows.map { row in
                    row.map { String(styled($0).characters) }.joined(separator: "\t")
                }
                .joined(separator: "\n")
            }
            let words = String(styled(line.words).characters)
            if case .item(let mark) = line.kind {
                return String(repeating: "  ", count: line.level) + "\(mark) \(words)"
            }
            return words
        }
        .joined(separator: "\n")
    }

    static let strong = Font.prose.weight(.semibold)

    /// The text so far of an answer being written. Its last line can end in the middle of a mark: a
    /// bold word is bold from its first letter, and the star of a list waits for its words.
    static func settled(_ text: String) -> String {
        let start = text.lastIndex(where: \.isNewline).map { text.index(after: $0) } ?? text.startIndex
        // A row of a table waits for its last bar, and the names of its columns for the rule under them.
        if isRow(text[start...]), String(text[start...]).trimmed.wholeMatch(of: /\|.*[^\\]\|/) == nil {
            return settled(String(text[..<start]))
        }
        let table = text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
            .reversed().drop { $0.isEmpty }.prefix { isRow($0) }
        if table.count == 1, let names = table.first { return String(text[..<names.startIndex]) }
        var line = String(text[start...])
        if line.trimmed.wholeMatch(of: /([\-*•>]|#{1,6}|\d+[.)]|`{1,3})?/) != nil {
            return String(text[..<start])
        }
        func isOpen(_ mark: String) -> Bool { line.components(separatedBy: mark).count.isMultiple(of: 2) }
        // Half of the two stars that open or close a bold word.
        if line.hasSuffix("*"), !line.hasSuffix("**"), isOpen("**") || line.hasSuffix(" *") {
            line.removeLast()
        }
        for mark in ["**", "`"] where isOpen(mark) {
            if line.hasSuffix(mark) {
                line.removeLast(mark.count)
            } else {
                while line.last?.isWhitespace == true { line.removeLast() }
                line += mark
            }
        }
        return String(text[..<start]) + line
    }

    /// The marks that say where a claim is from are listed under the answer, not in its words.
    static func lines(of text: String) -> [Line] {
        let words = text.replacing(/\s*\[(item|highlight|page):[A-Za-z0-9\-]+\]/, with: "")
        var found: [Line] = []
        var isCode = false
        var rest = words.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)[...]
        while let raw = rest.popFirst() {
            let line = raw.trimmingCharacters(in: .whitespaces)
            // In code an empty line is part of it.
            if line.isEmpty, !isCode { continue }
            if line.hasPrefix("```") {
                isCode.toggle()
                continue
            }
            if isCode {
                found.append(Line(kind: .code, words: String(raw)))
                continue
            }
            if line.contains("|"), let rule = rest.first, isRule(rule, under: cells(line)) {
                let names = cells(line)
                rest.removeFirst()
                var rows = [names]
                while let row = rest.first {
                    let said = cells(String(row))
                    // A line of prose may hold a bar: a row begins with one, or has a cell for each column.
                    guard isRow(row) || row.contains("|") && said.count == names.count else { break }
                    rest.removeFirst()
                    // As many as there are columns, whatever the model wrote, and no word lost.
                    rows.append(
                        names.indices.map { at in
                            at == names.count - 1
                                ? said.dropFirst(at).joined(separator: " | ") : at < said.count ? said[at] : ""
                        })
                }
                found.append(Line(kind: .table(rows), words: ""))
                continue
            }
            // A rule between two parts: the room between them says as much.
            if line.wholeMatch(of: /-{3,}|\*{3,}|_{3,}/) != nil { continue }
            let level = min(raw.prefix { $0 == " " || $0 == "\t" }.count / 2, 3)
            if let match = line.prefixMatch(of: /[-*•]\s+/) {
                found.append(
                    Line(
                        kind: .item("•"), words: String(line[match.range.upperBound...]), level: level))
            } else if let match = line.prefixMatch(of: /(\d+)[.)]\s+/) {
                found.append(
                    Line(
                        kind: .item("\(match.output.1)."),
                        words: String(line[match.range.upperBound...]), level: level))
            } else if let match = line.prefixMatch(of: />\s?/) {
                found.append(Line(kind: .quote, words: String(line[match.range.upperBound...])))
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

    /// The cells of a table's row; a bar behind a backslash is one of its words.
    private static func cells(_ line: String) -> [String] {
        let bar = "\u{0}"
        var row = line.trimmed.replacingOccurrences(of: "\\|", with: bar)
        if row.hasPrefix("|") { row.removeFirst() }
        if row.hasSuffix("|") { row.removeLast() }
        return row.components(separatedBy: "|").map { $0.trimmed.replacingOccurrences(of: bar, with: "|") }
    }

    private static func isRow(_ line: Substring) -> Bool { line.drop { $0 == " " }.hasPrefix("|") }

    /// Whether a line is the rule of dashes under the names of a table's columns.
    private static func isRule(_ line: Substring, under names: [String]) -> Bool {
        guard line.contains("|") else { return false }
        let rule = cells(String(line))
        return rule.count == names.count && rule.allSatisfy { $0.wholeMatch(of: /:?-+:?/) != nil }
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

/// A table of an answer. In columns where they have room, and else a row at a time under its first
/// cell, each other cell with the name of its column: on a phone three columns break their words.
private struct ChatTable: View {
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.horizontalSizeClass) private var width
    let rows: [[String]]

    private var names: [String] { rows.first ?? [] }
    private var hasRoom: Bool { !size.isAccessibilitySize && names.count <= (width == .regular ? 4 : 2) }

    var body: some View {
        if hasRoom {
            // Columns of one width. No `Grid`: what is said of its row is said of each cell, and a row is heard once.
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(rows.enumerated()), id: \.offset) { at, row in
                    if at > 0 { Divider() }
                    HStack(alignment: .top, spacing: 16) {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                            Text(ChatText.styled(cell)).font(at == 0 ? ChatText.strong : .prose)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(at == 0 ? names.map(plain).joined(separator: ", ") : said(row))
                    .accessibilityAddTraits(at == 0 ? .isHeader : [])
                }
            }
        } else if rows.count == 1 {
            // Its rows are still to come.
            Text(names.map(plain).joined(separator: " · ")).font(ChatText.strong)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(rows.dropFirst().enumerated()), id: \.offset) { at, row in
                    if at > 0 { Divider() }
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(Array(zip(names, row).enumerated()), id: \.offset) { at, pair in
                            if at == 0 {
                                Text(ChatText.styled(pair.1)).font(ChatText.strong)
                            } else if !pair.1.isEmpty {
                                Text(plain(pair.0)).font(.meta).foregroundStyle(Ink.inkMuted)
                                Text(ChatText.styled(pair.1))
                            }
                        }
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(said(row))
                }
            }
        }
    }

    private func plain(_ words: String) -> String { String(ChatText.styled(words).characters) }

    /// A row as it is heard: its first cell, then each other with the name of its column.
    private func said(_ row: [String]) -> String {
        zip(names, row).enumerated().filter { !$1.1.isEmpty }
            .map { at, pair in at == 0 ? plain(pair.1) : "\(plain(pair.0)): \(plain(pair.1))" }
            .joined(separator: ". ")
    }
}
