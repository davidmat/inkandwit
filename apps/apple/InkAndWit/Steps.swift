import SwiftUI
import UIKit

/// The way to another text of the list a text was opened from.
enum Way { case before, after }

/// A text beside the one that is read.
struct Neighbour: Equatable {
    var id: String
    var name: String
}

/// A list whose texts are read one after the other.
protocol ReadingOrder: AnyObject {
    func neighbours(of id: String) -> (before: Neighbour?, after: Neighbour?)
    /// Reads more of the list when this one is near the end of what was read of it.
    func reach(_ id: String, _ kept: Kept)
}

private func around<Kind>(
    _ id: String, in list: [Kind], _ neighbour: (Kind) -> Neighbour
) -> (before: Neighbour?, after: Neighbour?) {
    let names = list.map(neighbour)
    guard let at = names.firstIndex(where: { $0.id == id }) else { return (nil, nil) }
    return (at > 0 ? names[at - 1] : nil, at + 1 < names.count ? names[at + 1] : nil)
}

extension PeriodicalsModel: ReadingOrder {
    func neighbours(of id: String) -> (before: Neighbour?, after: Neighbour?) {
        around(id, in: entries) { Neighbour(id: $0.id, name: $0.name) }
    }

    func reach(_ id: String, _ kept: Kept) {
        if hasMore, entries.suffix(3).contains(where: { $0.id == id }) { more(kept) }
    }
}

extension ShelfModel: ReadingOrder {
    func neighbours(of id: String) -> (before: Neighbour?, after: Neighbour?) {
        around(id, in: items) { Neighbour(id: $0.id, name: $0.name) }
    }

    func reach(_ id: String, _ kept: Kept) {
        if hasMore, items.suffix(3).contains(where: { $0.id == id }) { more(kept) }
    }
}

/// What a reader knows of the texts beside its own, and the step to one of them.
struct Steps {
    var before: Neighbour?
    var after: Neighbour?
    /// The way the text that is shown was come to, when it was by a step.
    var came: Way?
    var go: (Way) -> Void = { _ in }

    func neighbour(_ way: Way) -> Neighbour? { way == .before ? before : after }
}

/// Shows one text of a list, and in its place the next or the one before: the way back leads to
/// the list, however many were read.
struct Stepping<Reader: View>: View {
    let first: String
    let order: (any ReadingOrder)?
    @ViewBuilder let reader: (_ id: String, _ steps: Steps) -> Reader

    @Environment(AppModel.self) private var app
    @State private var stepped: (id: String, way: Way)?

    private var id: String { stepped?.id ?? first }

    var body: some View {
        let beside = order?.neighbours(of: id)
        reader(
            id, Steps(before: beside?.before, after: beside?.after, came: stepped?.way, go: go)
        )
        .id(id)
        .task(id: id) { order?.reach(id, app.library.kept) }
    }

    private func go(_ way: Way) {
        guard let beside = order?.neighbours(of: id),
            let next = way == .before ? beside.before : beside.after
        else { return }
        stepped = (next.id, way)
    }
}

/// How far a text is pulled past its end, or down at its top.
@Observable
final class Pull {
    /// What the text gives way before letting go means a step: about a third of the screen for the
    /// finger, which nobody drags by accident.
    static let distance = 80.0

    private(set) var way: Way?
    private(set) var share = 0.0
    var isReady: Bool { share >= 1 }

    init() {
        #if DEBUG
            // The pictures cannot hold a finger on the screen: `-pulled YES`.
            if UserDefaults.standard.bool(forKey: "pulled") {
                way = .after
                share = 1
            }
        #endif
    }

    func moved(_ scroll: UIScrollView) {
        let inset = scroll.adjustedContentInset
        let top = -inset.top
        let end = max(top, scroll.contentSize.height + inset.bottom - scroll.bounds.height)
        let at = scroll.contentOffset.y
        let past = at > end ? at - end : max(0, top - at)
        // Most of a scroll is no pull, and changes nothing here.
        guard past > 0 || way != nil else { return }
        way = past > 0 ? (at > end ? .after : .before) : nil
        share = min(1, past / Self.distance)
    }

    func letGo() {
        way = nil
        share = 0
    }
}

/// The name of the text that comes, in the room a pull makes.
struct PullSign: View {
    let pull: Pull
    let steps: Steps

    var body: some View {
        ZStack {
            if let way = pull.way, let next = steps.neighbour(way) {
                VStack(spacing: 4) {
                    Label(
                        way == .after ? "Next" : "Previous",
                        systemImage: symbol(way))
                        .font(.meta)
                        .foregroundStyle(pull.isReady ? Ink.link : Ink.inkMuted)
                    Text(next.name).font(.rowTitle).foregroundStyle(Ink.ink).lineLimit(1)
                }
                .padding(.horizontal, Theme.margin)
                .padding(.vertical, 12)
                .opacity(pull.share)
                .frame(
                    maxWidth: .infinity, maxHeight: .infinity,
                    alignment: way == .after ? .bottom : .top)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .sensoryFeedback(.impact, trigger: pull.isReady) { _, isReady in
            isReady && pull.way.flatMap(steps.neighbour) != nil
        }
    }

    private func symbol(_ way: Way) -> String {
        let arrow = way == .after ? "arrow.down.circle" : "arrow.up.circle"
        return pull.isReady ? "\(arrow).fill" : arrow
    }
}

/// The same two steps in a reader's menu, for VoiceOver and for who does not pull.
struct StepButtons: View {
    let steps: Steps

    var body: some View {
        if steps.before != nil || steps.after != nil {
            Section {
                Button("Next article", systemImage: "chevron.down") { steps.go(.after) }
                    .disabled(steps.after == nil)
                Button("Previous article", systemImage: "chevron.up") { steps.go(.before) }
                    .disabled(steps.before == nil)
            }
        }
    }
}

extension View {
    /// What a reader needs for its steps: the sign of a pull over the text, and the text that comes
    /// in from the side it was pulled from.
    func steps(_ steps: Steps, pull: Pull) -> some View {
        modifier(Arriving(way: steps.came))
            .overlay { PullSign(pull: pull, steps: steps) }
    }
}

private struct Arriving: ViewModifier {
    let way: Way?
    @Environment(\.accessibilityReduceMotion) private var isStill
    @State private var isHere = false

    func body(content: Content) -> some View {
        let away: CGFloat = way == nil || isHere || isStill ? 0 : (way == .after ? 160 : -160)
        content
            .offset(y: away)
            .opacity(way == nil || isHere ? 1 : 0)
            .onAppear { withAnimation(.smooth(duration: 0.35)) { isHere = true } }
    }
}
