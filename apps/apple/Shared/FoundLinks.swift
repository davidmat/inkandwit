import Foundation

/// The web addresses in what was typed, pasted or shared, each once and in order. Where one is
/// written out in full, a bare word with a dot in it ("node.js") is no address beside it.
func links(in text: String) -> [String] {
    let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
    var whole: [String] = []
    var bare: [String] = []
    for match in detector?.matches(in: text, range: NSRange(text.startIndex..., in: text)) ?? [] {
        guard let scheme = match.url?.scheme?.lowercased(), ["http", "https"].contains(scheme),
            let typed = Range(match.range, in: text).map({ String(text[$0]) })
        else { continue }
        if typed.lowercased().hasPrefix("http") {
            whole.append(typed)
        } else {
            bare.append("https://\(typed)")
        }
    }
    var seen = Set<String>()
    return (whole.isEmpty ? bare : whole).filter { seen.insert($0).inserted }
}

/// The links a shared text is there for: all of them when it holds nothing else, as a list of links
/// does, and the first of a text that says something, whose others are beside the point.
func sharedLinks(in text: String) -> [String] {
    let all = links(in: text)
    let rest = all.reduce(text) { $0.replacingOccurrences(of: $1, with: " ") }
    return rest.contains(where: \.isLetter) ? Array(all.prefix(1)) : all
}

/// Where things were saved to: the shelf of one, and how many of several went to Reference.
func savedWords(_ shelves: [Shelf]) -> String {
    let count = shelves.count
    if let shelf = shelves.first, count == 1 { return String(localized: "Saved to \(shelf.place).") }
    let reference = shelves.count { $0 == .reference }
    if reference == 0 { return String(localized: "Saved \(count) items.") }
    return reference == count
        ? String(localized: "Saved \(count) items to Reference.")
        : String(localized: "Saved \(count) items, \(reference) of them to Reference.")
}

/// What an address says the thing behind it is, before anything was read, as the API files it
/// (`itemTypeForUrl` in packages/schema).
func itemType(ofLink link: String) -> ItemType {
    guard let parts = URLComponents(string: link),
        let host = parts.host?.lowercased().replacing(/^www\./, with: "")
    else { return .article }
    let path = parts.path
    switch UploadKind(URL(filePath: path)) {
    case .pdf: return .pdf
    case .epub: return .epub
    default: break
    }
    if ["youtube.com", "m.youtube.com", "youtu.be"].contains(host), path.count > 1 { return .video }
    if ["x.com", "twitter.com", "mobile.twitter.com"].contains(host), path.contains("/status") {
        return .tweet
    }
    if host == "github.com", path.wholeMatch(of: /\/[\w.\-]+\/[\w.\-]+\/?/) != nil { return .repo }
    return .article
}

/// Where the API puts a link by itself: a repository in Reference, anything else in Reading.
func filed(link: String) -> Shelf { itemType(ofLink: link) == .repo ? .reference : .reading }

extension API {
    /// Puts an item that is saved on a shelf, without the library on the phone.
    func put(_ item: String, on shelf: Shelf) async throws {
        try await run("PUT", ["items", item, "shelf"], body: ["shelf": shelf.rawValue])
    }

    /// Saves a page to the shelf the member picked. Only their own pick moves it, and only between
    /// Reading and Reference: what was archived or read stays where it is. The answer says where it
    /// is now, which is where it was when it could not be moved.
    func savePage(_ url: String, html: String? = nil, to picked: Shelf?) async throws -> SaveResponse {
        var saved = try await savePage(url, html: html)
        let now = saved.shelf ?? .reading
        guard let picked, picked != now, [.reading, .reference].contains(now) else { return saved }
        if (try? await put(saved.id, on: picked)) != nil { saved.shelf = picked }
        return saved
    }
}
