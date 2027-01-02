import Foundation

extension PitchFormat {
    static let all: [PitchFormat] = [.x, .linkedin, .article]

    var words: String {
        switch self {
        case .x: String(localized: "X post or thread")
        case .linkedin: String(localized: "LinkedIn post")
        case .article: String(localized: "Long-form article")
        default: rawValue.capitalized
        }
    }
}

/// A draft's text between what is stored, what the editor shows and what leaves the app: the same
/// rules as the web app has (`publicist.ts` in packages/schema, `citations.ts` in apps/web). What is
/// stored ties a claim to its source with a mark such as `[highlight:<id>]`.
enum DraftText {
    /// The most the API takes, counted as it counts them.
    static let limit = 100_000
    static let titleLimit = 300
    private static let postLimit = 280
    private static let threadLimit = 12
    private static let linkedInLimit = 3000

    /// `type:id` of a source, as its mark has it.
    static func key(_ citation: DraftCitation) -> String {
        "\(citation.type.rawValue):\(citation.id)"
    }

    // MARK: The editor

    /// A source's number as the editor writes it, with a space that breaks no line.
    static func number(_ n: Int) -> String { "[source\u{00A0}\(n)]" }

    /// Whether a text can be shown with numbers: not when it holds the words of a number some
    /// source has, which would come back as that source's mark.
    static func isNumberable(_ body: String, _ keys: [String]) -> Bool {
        !body.matches(of: /\[source\s([1-9][0-9]{0,3})\]/)
            .contains { Int($0.output.1).map { $0 <= keys.count } == true }
    }

    /// The stored text as the editor shows it: each mark of a listed source as its number.
    static func numbered(_ body: String, _ keys: [String]) -> String {
        body.replacing(/\[((?:highlight|note|item):[A-Za-z0-9\-]+)\]/) { mark in
            keys.firstIndex(of: String(mark.output.1)).map { number($0 + 1) }
                ?? String(mark.output.0)
        }
    }

    /// The editor's text as it is stored: each number a source has as that source's mark.
    static func stored(_ text: String, _ keys: [String]) -> String {
        text.replacing(/\[source\s([1-9][0-9]{0,3})\]/) { number in
            guard let n = Int(number.output.1), n <= keys.count else {
                return String(number.output.0)
            }
            return "[\(keys[n - 1])]"
        }
    }

    /// An article's text without the title over it, and what stands between the two; nil where it
    /// does not open with its own title. The title has a field of its own.
    static func underTitle(_ body: String, _ title: String) -> (gap: String, text: String)? {
        let head = "# \(title)"
        guard !title.isEmpty, body.hasPrefix(head) else { return nil }
        let rest = body.dropFirst(head.count)
        let gap = rest.prefix { $0.isNewline }
        guard rest.isEmpty || !gap.isEmpty else { return nil }
        return (String(gap), String(rest.dropFirst(gap.count)))
    }

    // MARK: What leaves

    /// A text without its marks, with the spaces they leave tidied.
    static func withoutMarks(_ body: String) -> String {
        body.replacing(/\[(?:highlight|note|item):[A-Za-z0-9\-]+\]/, with: "")
            .replacing(/[ \t]+(?=[.,;:!?)])/, with: "")
            .replacing(/[ \t]+$/.anchorsMatchLineEndings(), with: "")
            .replacing(/(\S)[ \t]{2,}/) { "\($0.output.1) " }
    }

    /// The posts of a thread: what is between lines that hold only `---`.
    static func posts(_ body: String) -> [String] {
        var posts = [""]
        for line in body.split(separator: "\n", omittingEmptySubsequences: false) {
            if line.trimmingCharacters(in: .whitespaces) == "---" {
                posts.append("")
            } else {
                posts[posts.count - 1] += "\(line)\n"
            }
        }
        return posts.map(\.trimmed).filter { !$0.isEmpty }
    }

    /// How long it is without its marks, as the places it goes to count.
    static func length(_ body: String) -> Int { withoutMarks(body).trimmed.utf16.count }

    /// What is wrong with a text for its format.
    static func problem(_ format: PitchFormat, _ body: String) -> String? {
        if body.utf16.count > limit {
            return String(localized: "This is longer than a draft can be, so the end is not saved yet.")
        }
        switch format {
        case .x:
            let thread = posts(body)
            if thread.count > threadLimit {
                return String(localized: "An X thread has at most \(threadLimit) posts.")
            }
            return thread.firstIndex { length($0) > postLimit }.map {
                String(localized: "Post \($0 + 1) is longer than \(postLimit) characters.")
            }
        case .linkedin where length(body) > linkedInLimit:
            return String(localized: "A LinkedIn post is at most \(linkedInLimit) characters.")
        default: return nil
        }
    }

    /// The text to copy or share. A post loses its marks; an article keeps its sources as numbers,
    /// with their addresses at its end. The member's own notes are their own words, and no source.
    static func leaving(
        _ format: PitchFormat, title: String, body: String, citations: [DraftCitation]
    ) -> String {
        guard format == .article else {
            let text = withoutMarks(body).trimmed
            return format == .x ? posts(text).joined(separator: "\n\n") : text
        }
        var addresses: [String] = []
        var sources: [String] = []
        let numbered = body.replacing(/\[((?:highlight|note|item):[A-Za-z0-9\-]+)\]/) { mark in
            guard let source = citations.first(where: { key($0) == mark.output.1 }), !source.owner
            else { return "" }
            if !addresses.contains(source.url) {
                addresses.append(source.url)
                sources.append("[\(addresses.count)] \(source.title): \(source.url)")
            }
            return "[\((addresses.firstIndex(of: source.url) ?? 0) + 1)]"
        }
        let text = withoutMarks(numbered).trimmed
        let head = text.prefixMatch(of: /#\s/) == nil ? "# \(title)\n\n" : ""
        let end = sources.isEmpty ? "" : String(localized: "\n\nSources\n") + sources.joined(separator: "\n")
        return head + text + end
    }
}
