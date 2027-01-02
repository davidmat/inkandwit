import Foundation

/// The app's words for a type, a shelf, a time and a place, as the web app has them.
extension ItemType {
    var words: String {
        switch self {
        case .video: String(localized: "Video")
        case .audio: String(localized: "Audio")
        case .tweet: String(localized: "Thread")
        case .pdf: "PDF"
        case .epub: "EPUB"
        case .repo: String(localized: "Repository")
        case .tool: String(localized: "Tool")
        default: String(localized: "Article")
        }
    }
}

struct Move: Hashable, Identifiable {
    var shelf: Shelf
    var words: String
    var symbol: String
    var id: Shelf { shelf }

    static let done = Move(shelf: .done, words: String(localized: "Mark as read"), symbol: "checkmark")
    static let unread = Move(shelf: .reading, words: String(localized: "Mark as unread"), symbol: "circle")
    static let archive = Move(shelf: .stacks, words: String(localized: "Archive"), symbol: "archivebox")
    static let keep = Move(
        shelf: .reference, words: String(localized: "Keep as reference"), symbol: "books.vertical")
    static let back = Move(shelf: .reading, words: String(localized: "Move to Reading"), symbol: "book")
}

/// The shelf an item is on, as the member reads it: what is on the shelf `done` is read (decision
/// 1125).
extension Shelf {
    var words: String {
        switch self {
        case .reading: String(localized: "Unread")
        case .reference: String(localized: "Reference")
        case .done: String(localized: "Read")
        case .stacks: String(localized: "Archive (place)", defaultValue: "Archive")
        default: rawValue.capitalized
        }
    }

    /// Where a thing went: the place is Reading, and Unread is one of its views.
    var place: String { self == .reading ? String(localized: "Reading") : words }

    /// Where an item can go from here, its primary move first.
    var moves: [Move] {
        switch self {
        case .reading: [.done, .archive, .keep]
        case .reference: [.back, .archive]
        // As in a list of mail, what is read can still be archived (decision 1125).
        case .done: [.unread, .archive]
        default: [.back]
        }
    }
}

extension Item {
    nonisolated var isUpload: Bool { url.hasPrefix("upload:") }
    var isProcessing: Bool { status == .queued || status == .extracting }

    /// Its title; before the page gave one, what its address says.
    nonisolated var name: String {
        title ?? (isUpload ? String(localized: "Uploaded file") : addressInWords(url))
    }

    nonisolated var place: String {
        if isUpload { return String(localized: "Uploaded file") }
        return site ?? URL(string: url)?.host().map(bareHost) ?? url
    }

    /// How far a list says the member is, or nil where a bar would say nothing (decision 820).
    var shownProgress: Double? {
        guard status == .ready, shelf != .reference, shelf != .done else { return nil }
        if progress == .finished { return 1 }
        return readingFraction >= 0.1 ? readingFraction : nil
    }

    /// The line under the title: where it is from, what it is, its shelf and its age.
    func meta(showsShelf: Bool, now: Date = .now) -> String {
        if status == .failed {
            return isUpload
                ? String(localized: "Couldn't read this file") : String(localized: "Couldn't read this page")
        }
        var parts = [place]
        if type != .article { parts.append(type.words) }
        if showsShelf { parts.append(shelf.words) }
        parts.append(isProcessing ? String(localized: "Saving…") : age(of: createdAt, now: now))
        return parts.joined(separator: " · ")
    }

    /// Why it could not be read, in the API's sentence (decisions 906 and 1167).
    var whyFailed: String {
        [
            isUpload
                ? String(localized: "Couldn't read this file.")
                : String(localized: "Couldn't read this page."),
            error.map(pageWords),
        ].compactMap { $0 }
            .joined(separator: " ")
    }

    /// The day it was published.
    var published: String? {
        publishedOn.flatMap { day in
            try? Date(day.prefix(10), strategy: .iso8601.year().month().day())
        }
        .map { $0.formatted(date: .abbreviated, time: .omitted) }
    }

    /// The line under the title in the reader.
    var byline: String {
        [author, place, published].compactMap { $0 }.joined(separator: " · ")
    }
}

extension String {
    nonisolated var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    nonisolated var firstLarge: String { prefix(1).uppercased() + dropFirst() }
}

/// Why a page or a feed was not read, without the number a site answered with, which says nothing to a reader.
nonisolated func pageWords(_ reason: String) -> String {
    guard let found = reason.firstMatch(of: /^[Tt]he (page|feed) answered (\d{3})\b/) else {
        return heard(reason)
    }
    let isPage = found.output.1 == "page"
    switch Int(found.output.2) ?? 0 {
    case 401, 402, 403, 407, 429, 451: return String(localized: "The site did not let the library read it.")
    case 404, 410:
        return isPage
            ? String(localized: "The page is no longer there.")
            : String(localized: "The feed is no longer there.")
    case 500...: return String(localized: "The site had a fault of its own.")
    default:
        return isPage
            ? String(localized: "The site did not give the page.")
            : String(localized: "The site did not give the feed.")
    }
}

/// An address as a member reads it: whose post it is, else the site and the path alone.
nonisolated func addressInWords(_ address: String) -> String {
    guard let parts = URLComponents(string: address), let host = parts.host.map(bareHost)
    else { return address }
    if ["x.com", "twitter.com", "mobile.twitter.com"].contains(host),
        let post = parts.path.firstMatch(of: /^\/(\w+)\/status\/\d+/), post.output.1 != "i"
    {
        return String(localized: "Post by @\(post.output.1)")
    }
    return host + (parts.path.hasSuffix("/") ? String(parts.path.dropLast()) : parts.path)
}

nonisolated func bareHost(_ host: String) -> String {
    host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
}

func itemsWords(_ count: Int) -> String {
    count == 1 ? String(localized: "1 item") : String(localized: "\(count) items")
}

/// "just now", "12 min ago", "3 h ago", "2 d ago", then the day (decision 831).
/// Its spaces do not break, so that it moves to the next line whole.
func age(of milliseconds: Double, now: Date = .now) -> String {
    let date = Date(timeIntervalSince1970: milliseconds / 1000)
    let minutes = Int(now.timeIntervalSince(date) / 60)
    if minutes < 1 { return String(localized: "just now") }
    if minutes < 60 { return String(localized: "\(minutes)\u{A0}min\u{A0}ago") }
    if minutes < 24 * 60 { return String(localized: "\(minutes / 60)\u{A0}h\u{A0}ago") }
    if minutes < 7 * 24 * 60 { return String(localized: "\(minutes / (24 * 60))\u{A0}d\u{A0}ago") }
    let sameYear = Calendar.current.isDate(date, equalTo: now, toGranularity: .year)
    let day = Date.FormatStyle.dateTime.month(.abbreviated).day()
    return date.formatted(sameYear ? day : day.year())
}

/// The web address in what was typed or pasted: the first link in it, or a bare host made one.
func link(in text: String) -> String? {
    let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
    let range = NSRange(text.startIndex..., in: text)
    for match in detector?.matches(in: text, range: range) ?? [] {
        guard let url = match.url, let scheme = url.scheme?.lowercased() else { continue }
        guard scheme == "https" || scheme == "http" else { continue }
        // Without a scheme the detector says http; the page is asked for over https.
        let typed = Range(match.range, in: text).map { String(text[$0]) } ?? ""
        return typed.lowercased().hasPrefix("http") ? typed : "https://\(typed)"
    }
    return nil
}

extension SyncSource {
    /// The member's name for it, else its own, else where it is.
    var name: String { title ?? feedTitle ?? URL(string: address)?.host().map(bareHost) ?? address }

    /// Why it was not read the last time, when it was not. What the API could not put in words holds
    /// those of a program.
    var trouble: String? {
        guard status == .failing else { return nil }
        guard let error, !error.hasPrefix(String(localized: "the source could not be read")) else {
            return String(localized: "It could not be read the last time.")
        }
        return pageWords(error)
    }
}

extension Entry {
    /// Its title; of a post that has none, how it begins.
    var name: String {
        if let title { return title }
        guard let summary else { return addressInWords(url) }
        return summary.count > 80 ? "\(String(summary.prefix(80)).trimmed)…" : summary
    }
    var isRead: Bool { readAt != nil }
    var isSaved: Bool { state == .saved }

    /// The line over its title in a list.
    func meta(source: String?, now: Date = .now) -> String {
        [source ?? sourceTitle, age(of: publishedAt ?? createdAt, now: now)]
            .compactMap { $0 }.joined(separator: " · ")
    }

    /// The same in the list of its one source, which says the source itself.
    func metaInSource(_ source: String?, now: Date = .now) -> String {
        [author == source ? nil : author, age(of: publishedAt ?? createdAt, now: now)]
            .compactMap { $0 }.joined(separator: " · ")
    }

    /// The line under its title in the reader: its source, its author and its day.
    func byline(source: String?) -> String {
        let place = source ?? sourceTitle
        let day = publishedAt.map { Date(timeIntervalSince1970: $0 / 1000) }
        return [
            place, author == place ? nil : author,
            day?.formatted(date: .abbreviated, time: .omitted),
        ]
        .compactMap { $0 }.joined(separator: " · ")
    }
}
