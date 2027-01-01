import SwiftUI

/// A list and, beside it, what was opened from it (decision 1571). In a narrow window the system puts
/// the two over each other, and what is open stays as it is: nothing is made anew when a window gets
/// another size.
struct Columns<Side: View, Place: View>: View {
    let tab: Standing.Tab
    /// What stands beside the list before anything was opened from it.
    let nothing: (title: String, symbol: String)
    @ViewBuilder let list: Side
    @ViewBuilder let place: (LibraryPlace) -> Place

    @Environment(AppModel.self) private var app
    @State private var showing = NavigationSplitViewVisibility.doubleColumn
    /// Which of the two a narrow window shows.
    @State private var column = NavigationSplitViewColumn.sidebar
    @Environment(\.hasRoom) private var hasRoom

    private var open: [LibraryPlace] { app.standing[tab] }

    var body: some View {
        NavigationSplitView(columnVisibility: $showing, preferredCompactColumn: $column) {
            list
                .environment(\.opensBeside, OpensBeside(tab: tab, standing: app.standing))
                .navigationSplitViewColumnWidth(min: 300, ideal: 360, max: 420)
        } detail: {
            NavigationStack(path: further) {
                Group {
                    if let first = open.first {
                        place(first)
                            .environment(\.closes, ClosesBeside(tab: tab, standing: app.standing))
                            .id(Opened(place: first, time: app.standing.opened))
                    } else {
                        ContentUnavailableView {
                            Label {
                                Text(nothing.title).foregroundStyle(Ink.ink)
                            } icon: {
                                Image(systemName: nothing.symbol).foregroundStyle(Ink.inkMuted)
                            }
                        }
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .onPaper()
                    }
                }
                .libraryPlaces()
            }
        }
        .navigationSplitViewStyle(.balanced)
        .onChange(of: Opened(place: open.first, time: app.standing.opened), initial: true) {
            column = open.isEmpty ? .sidebar : .detail
        }
        // The way back in a narrow window: what was open is left, as on an iPhone, and can be opened again.
        .onChange(of: column) { _, now in
            if now == .sidebar, !hasRoom { app.standing[tab] = [] }
        }
    }

    private struct Opened: Hashable {
        var place: LibraryPlace?
        var time: Int
    }

    /// What was opened from the text, over it.
    private var further: Binding<[LibraryPlace]> {
        Binding {
            Array(open.dropFirst())
        } set: { now in
            guard let first = open.first else { return }
            app.standing[tab] = [first] + now
        }
    }
}

extension AppModel {
    /// What is chosen in a list with a text beside it: the text that is open, also when it was stepped
    /// to. `several` is told of more than one, which a keyboard or a pointer can choose at once.
    func beside(
        _ tab: Standing.Tab, hasRoom: Bool, _ place: @escaping (String) -> LibraryPlace,
        several: @escaping (Set<String>) -> Void = { _ in }
    ) -> Binding<Set<String>> {
        Binding { [standing] in
            Set([standing.shown(on: tab)].compactMap { $0 })
        } set: { [standing] chosen in
            let now = standing.shown(on: tab)
            if chosen.count > 1 { return several(chosen) }
            if let id = chosen.first {
                if id != now { standing.open(place(id), on: tab) }
            } else if !hasRoom {
                // The way back in a narrow window. Beside each other, a row that left its list leaves
                // the text that is read alone.
                standing[tab] = []
            }
        }
    }
}

/// What leads to a place: a link, or where a text stands beside the list, a button that opens it there.
struct PlaceLink<Label: View>: View {
    let place: LibraryPlace
    @ViewBuilder let label: Label
    @Environment(\.opensBeside) private var opensBeside

    var body: some View {
        if let opensBeside {
            Button { opensBeside(place) } label: { label }
        } else {
            NavigationLink(value: place) { label }
        }
    }
}

extension View {
    /// A row on paper, which says by its ground that its text is the one open beside the list.
    func openRow(_ id: String) -> some View { modifier(OpenRow(id: id)) }
}

private struct OpenRow: ViewModifier {
    let id: String
    @Environment(AppModel.self) private var app
    @Environment(\.opensBeside) private var opensBeside
    @Environment(\.hasRoom) private var hasRoom

    func body(content: Content) -> some View {
        let isOpen = hasRoom && opensBeside.map { app.standing.shown(on: $0.tab) == id } ?? false
        content.listRowBackground(isOpen ? Ink.tint.color : Color.clear)
    }
}

/// A row of a list that leads to a place. Beside a text it is chosen, which the list does itself.
struct PlaceRow<Label: View>: View {
    let place: LibraryPlace
    @ViewBuilder let label: Label
    @Environment(\.opensBeside) private var opensBeside

    var body: some View {
        if opensBeside == nil {
            NavigationLink(value: place) { label }
        } else {
            label.frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
                .accessibilityAddTraits(.isButton)
        }
    }
}
