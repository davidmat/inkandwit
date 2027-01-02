import Foundation
import WidgetKit

/// Writes what the widgets show, each time it is another than before, and has them drawn again
/// (decision 1582).
final class Glances {
    private let file: GlanceFile
    private let redraw: () -> Void
    /// Goes up when the library leaves the phone: what was being counted is then not written.
    private var turn = 0
    /// How long the texts take, by the version that was counted.
    private var lengths: [String: (version: Double, minutes: Int?)] = [:]

    init(file: GlanceFile, redraw: @escaping () -> Void = { WidgetCenter.shared.reloadAllTimelines() }) {
        self.file = file
        self.redraw = redraw
    }

    static var shared: Glances? { GlanceFile.shared.map { Glances(file: $0) } }

    func tell(_ kept: Kept) async {
        // Until the library was read once, nothing is known of it.
        guard kept.me != nil, kept.isWhole else { return }
        let mine = turn
        var items = kept.upNext.map(\.item)
        if items.isEmpty { items = kept.items(.reading, limit: 3) }
        var next: [Glance.Text] = []
        for item in items.prefix(3) {
            next.append(
                Glance.Text(
                    id: item.id, title: String(item.name.prefix(200)), site: item.place,
                    minutes: await minutes(item, kept)))
        }
        guard mine == turn else { return }
        let cards = (kept.last("bulletin", as: CardList.self)?.cards ?? [])
        let now = Glance(
            next: next, unread: kept.count(.reading),
            card: cards.first.map { String($0.body.prefix(400)) },
            fresh: cards.count { $0.state == .new })
        guard now != file.read(), (try? file.write(now)) != nil else { return }
        redraw()
    }

    /// The member signed out, or their session ended.
    func clear() {
        turn += 1
        lengths = [:]
        file.delete()
        redraw()
    }

    /// As the reader says it of a text (`readingTime` in apps/apple/reader): nothing of what is
    /// played, of a post, of a PDF or of a text of a minute.
    private func minutes(_ item: Item, _ kept: Kept) async -> Int? {
        guard ![.video, .audio, .tweet, .pdf].contains(item.type),
            let version = kept.heldVersion(item.id)
        else { return nil }
        if let known = lengths[item.id], known.version == version { return known.minutes }
        guard let text = kept.text(item.id)?.json else { return nil }
        let minutes = await Self.minutes(text)
        lengths[item.id] = (version, minutes)
        return minutes
    }

    /// Words a minute, as `WORDS_A_MINUTE` in packages/reader.
    private nonisolated static let pace = 238.0

    @concurrent nonisolated static func minutes(_ json: Data) async -> Int? {
        var count = 0
        let words = Texts.read(json)
        words.enumerateSubstrings(
            in: words.startIndex..., options: [.byWords, .substringNotRequired]
        ) { _, _, _, _ in count += 1 }
        let minutes = Int((Double(count) / pace).rounded(.up))
        return minutes >= 2 ? minutes : nil
    }
}

extension Texts {
    /// The words of a text that are read, without what is folded under a player and what a picture
    /// shows.
    static func read(_ json: Data) -> String {
        guard let content = try? JSONSerialization.jsonObject(with: json),
            let bare = try? JSONSerialization.data(withJSONObject: bare(content))
        else { return "" }
        return words(of: bare)
    }

    private static func bare(_ value: Any) -> Any {
        if let list = value as? [Any] { return list.map(bare) }
        guard let fields = value as? [String: Any] else { return value }
        return fields.filter { $0.key != "transcript" && $0.key != "description" }.mapValues(bare)
    }
}
