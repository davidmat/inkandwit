import SwiftUI

/// What a keyboard can do beyond what the system does by itself (decision 1573). Each has a place in the
/// menus, which an iPad shows at the top of its screen and both show while Command is held.
enum Key: String, CaseIterable, Identifiable {
    // Of the text that is open.
    case next, previous
    case read, archive, reading, reference, save, collections, delete
    case details, contents, find, larger, smaller, listen, other
    case highlight, note, region, comment, comments
    case original, copyLink, share, keep, report
    // Of the list.
    case refresh, view1, view2, view3, view4, select, order, sources, readAll, older, newer

    var id: Self { self }

    static let steps: [Key] = [.next, .previous]
    static let moves: [Key] = [.read, .archive, .reading, .reference, .save, .collections, .delete]
    static let looks: [Key] = [.details, .contents, .find, .larger, .smaller, .listen, .other]
    static let marks: [Key] = [.highlight, .note, .region, .comment, .comments]
    static let ways: [Key] = [.original, .copyLink, .share, .keep, .report]
    static let views: [Key] = [.view1, .view2, .view3, .view4]
    static let list: [Key] = [.refresh, .select, .order, .sources, .readAll, .older, .newer]

    /// Its name in the menu, in the capitals menus have, while no screen has one of its own for it.
    var words: String {
        switch self {
        case .next: "Next"
        case .previous: "Previous"
        case .read: "Mark as Read"
        case .archive: "Archive"
        case .reading: "Move to Reading"
        case .reference: "Keep as Reference"
        case .save: "Save to Your Library"
        case .collections: "Collections…"
        case .delete: "Delete"
        case .details: "Show Details"
        case .contents: "Next Heading"
        case .find: "Find in the Text…"
        case .larger: "Larger Text"
        case .smaller: "Smaller Text"
        case .listen: "Listen"
        case .other: "Show the Other Version"
        case .highlight: "Highlight"
        case .note: "Highlight with a Note"
        case .region: "Capture a Region"
        case .comment: "Comment"
        case .comments: "Show Comments"
        case .original: "Open the Original"
        case .copyLink: "Copy the Link"
        case .share: "Share…"
        case .keep: "Keep on This \(ThisDevice.name)"
        case .report: "Report a Problem…"
        case .refresh: "Refresh"
        case .view1: "First View"
        case .view2: "Second View"
        case .view3: "Third View"
        case .view4: "Fourth View"
        case .select: "Select Several"
        case .order: "Oldest First"
        case .sources: "Sources…"
        case .readAll: "Mark All as Read…"
        case .older: "Mark Older as Read"
        case .newer: "Mark Newer as Read"
        }
    }

    /// Mail's, Safari's and Notes' own where they have one for it.
    var shortcut: KeyboardShortcut {
        switch self {
        case .next: .init(.downArrow, modifiers: [.command, .option])
        case .previous: .init(.upArrow, modifiers: [.command, .option])
        case .read: .init("u", modifiers: [.command, .shift])
        case .archive: .init("a", modifiers: [.command, .control])
        case .reading: .init("r", modifiers: [.command, .control])
        case .reference: .init("e", modifiers: [.command, .control])
        case .save: .init("s")
        case .collections: .init("k", modifiers: [.command, .shift])
        case .delete: .init(.delete)
        case .details: .init("i")
        case .contents: .init("j", modifiers: [.command, .option])
        case .find: .init("f")
        case .larger: .init("+")
        case .smaller: .init("-")
        case .listen: .init("l", modifiers: [.command, .option])
        case .other: .init("v", modifiers: [.command, .option])
        case .highlight: .init("h", modifiers: [.command, .shift])
        case .note: .init("n", modifiers: [.command, .shift])
        case .region: .init("r", modifiers: [.command, .shift])
        case .comment: .init("m", modifiers: [.command, .shift])
        case .comments: .init("m", modifiers: [.command, .option])
        case .original: .init("o", modifiers: [.command, .shift])
        case .copyLink: .init("c", modifiers: [.command, .shift])
        case .share: .init("s", modifiers: [.command, .shift])
        case .keep: .init("d", modifiers: [.command, .shift])
        case .report: .init("p", modifiers: [.command, .shift])
        case .refresh: .init("r")
        case .view1: .init("1", modifiers: .control)
        case .view2: .init("2", modifiers: .control)
        case .view3: .init("3", modifiers: .control)
        case .view4: .init("4", modifiers: .control)
        case .select: .init("e", modifiers: [.command, .shift])
        case .order: .init("o", modifiers: [.command, .option])
        case .sources: .init("l", modifiers: [.command, .shift])
        case .readAll: .init("u", modifiers: [.command, .option])
        case .older: .init("]", modifiers: [.command, .option])
        case .newer: .init("[", modifiers: [.command, .option])
        }
    }
}

/// What the screens that are shown do for each key. The one that came last is asked first.
@Observable
final class Keys {
    struct Act {
        var words: String?
        var isOn = true
        /// Closes what lies over the screen, so it is pressed while that is there.
        var closes = false
        var go: () -> Void
    }

    private var screens: [(id: UUID, acts: [Key: Act])] = []

    subscript(key: Key) -> Act? { screens.last { $0.acts[key] != nil }?.acts[key] }

    fileprivate func take(_ acts: [Key: Act], from screen: UUID) {
        if let at = screens.firstIndex(where: { $0.id == screen }) {
            screens[at].acts = acts
        } else {
            screens.append((screen, acts))
        }
    }

    fileprivate func letGo(of screen: UUID) { screens.removeAll { $0.id == screen } }

    /// Does it, unless something lies over the screen that it is about.
    func press(_ key: Key) {
        guard let act = self[key], act.isOn, act.closes || !Self.isCovered else { return }
        act.go()
    }

    static var isCovered: Bool { sheet != nil }

    /// Whether a question or another sheet lies over the sheet.
    static var isCoveredTwice: Bool { sheet?.presentedViewController != nil }

    private static var sheet: UIViewController? {
        UIApplication.shared.connectedScenes.lazy
            .compactMap { ($0 as? UIWindowScene)?.keyWindow?.rootViewController?.presentedViewController }
            .first { !$0.isBeingDismissed }
    }
}

extension View {
    /// What this screen does for each key while it is shown. `follows` is what its answers depend on
    /// beside their words.
    func keys(_ acts: [Key: Keys.Act], follows: AnyHashable? = nil) -> some View {
        modifier(WithKeys(acts: acts, follows: follows))
    }
}

private struct WithKeys: ViewModifier {
    let acts: [Key: Keys.Act]
    let follows: AnyHashable?
    @Environment(AppModel.self) private var app
    @State private var id = UUID()
    @State private var isShown = false

    private struct Said: Equatable {
        var words: [Key: String]
        var follows: AnyHashable?
    }

    private var said: Said {
        Said(words: acts.mapValues { "\($0.words ?? "") \($0.isOn)" }, follows: follows)
    }

    func body(content: Content) -> some View {
        content
            .onAppear {
                isShown = true
                app.keys.take(acts, from: id)
            }
            .onChange(of: said) { if isShown { app.keys.take(acts, from: id) } }
            .onDisappear {
                isShown = false
                app.keys.letGo(of: id)
            }
    }
}

/// The app's menus. What cannot be done where the member is stays in its place and is pale.
struct InkCommands: Commands {
    let app: AppModel

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Entry(app: app, words: "Add…", key: "n") { app.isAdding = true }
        }
        CommandGroup(replacing: .appSettings) {
            Entry(app: app, words: "Account…", key: ",") { app.showsAccount = true }
        }
        CommandMenu("Text") {
            items(Key.steps)
            Divider()
            items(Key.moves)
            Divider()
            items(Key.looks)
            Divider()
            items(Key.marks)
            Divider()
            items(Key.ways)
        }
        CommandMenu("List") {
            items(Key.views)
            Divider()
            items(Key.list)
        }
        CommandMenu("Go") {
            place("Reading", "1", .reading)
            place("Reference", "2", .reference)
            place("Feeds", "3", .periodicals)
            place("Librarian", "4", .librarian)
            Entry(app: app, words: "Search", key: "f", modifiers: [.command, .option]) { app.search() }
            Divider()
            Button("Close") { if !Keys.isCoveredTwice { app.closeSheet() } }
                .keyboardShortcut(.cancelAction)
                .disabled(!app.hasSheet)
            if ThisDevice.isPad {
                Divider()
                place("Collections", "5", .collections)
                place("Writing Desk", "6", .desk)
                place("Deleted", "7", .deleted)
            }
        }
    }

    private func items(_ keys: [Key]) -> some View { ForEach(keys) { Item(app: app, key: $0) } }

    private func place(_ words: String, _ key: KeyEquivalent, _ tab: Standing.Tab) -> some View {
        Entry(app: app, words: words, key: key) {
            if let place = tab.place { app.open(place, tab) } else { app.standing.tab = tab }
        }
    }

    /// Something that can be done wherever the member is, once signed in.
    private struct Entry: View {
        let app: AppModel
        let words: String
        let key: KeyEquivalent
        var modifiers: EventModifiers = .command
        let go: () -> Void

        var body: some View {
            Button(words) { if !Keys.isCovered { go() } }
                .keyboardShortcut(key, modifiers: modifiers)
                .disabled(!app.isSignedIn || !app.isAllowed)
        }
    }

    private struct Item: View {
        let app: AppModel
        let key: Key

        var body: some View {
            let act = app.keys[key]
            Button(act?.words ?? key.words) { app.keys.press(key) }
                .keyboardShortcut(key.shortcut)
                .disabled(act?.isOn != true)
        }
    }
}

/// The web app's keys without Command: `/`, `n`, `z`, `j` and `k`. What is typed in a field is the
/// field's.
struct BareKeys: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        ZStack {
            key("Go to Search", "/") { app.search() }
            key("Add Something", "n") { app.isAdding = true }
            key("Undo the Last Change", "z") { if let notice = app.notice, notice.undo != nil { app.undo(notice) } }
            key("Next Text", "j") { app.keys.press(.next) }
            key("Previous Text", "k") { app.keys.press(.previous) }
        }
        .opacity(0)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func key(_ words: String, _ key: KeyEquivalent, _ go: @escaping () -> Void) -> some View {
        Button(words) { if !Keys.isCovered { go() } }.keyboardShortcut(key, modifiers: [])
            .accessibilityHidden(true)
    }
}

// MARK: What every reader has

extension Steps {
    var keys: [Key: Keys.Act] {
        guard before != nil || after != nil else { return [:] }
        return [
            .next: .init(isOn: after != nil) { go(.after) },
            .previous: .init(isOn: before != nil) { go(.before) },
        ]
    }
}

extension Move {
    /// The key it has, and its name in a menu.
    var key: (Key, String) {
        switch shelf {
        case .done: (.read, "Mark as Read")
        case .stacks: (.archive, "Archive")
        case .reference: (.reference, "Keep as Reference")
        // What was read is marked as unread with the key that marked it as read.
        default: self == .unread ? (.read, "Mark as Unread") : (.reading, "Move to Reading")
        }
    }
}

extension ReaderPage {
    func keys(finds: Bool) -> [Key: Keys.Act] {
        var keys: [Key: Keys.Act] = [
            .larger: .init { [weak self] in self?.size(by: 1) },
            .smaller: .init { [weak self] in self?.size(by: -1) },
        ]
        if finds { keys[.find] = .init { [weak self] in self?.find() } }
        return keys
    }

    /// What can be done with the address a text is from.
    func keys(of address: URL?, _ openURL: OpenURLAction) -> [Key: Keys.Act] {
        guard let address else { return [:] }
        return [
            .original: .init { openURL(address, prefersInApp: true) },
            .copyLink: .init { UIPasteboard.general.url = address },
            .share: .init { [weak self] in self?.share(address) },
        ]
    }

    private func size(by step: Int) {
        let now = ReadingLook.kept.step + step
        guard ReadingLook.scales.indices.contains(now) else { return }
        UserDefaults.standard.set(now, forKey: ReadingLook.stepKey)
        dress()
    }
}
