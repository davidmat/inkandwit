import SwiftUI

// What an iPad has and a phone has not (decisions 1570 to 1574). Everything here leaves an iPhone as it is.

extension EnvironmentValues {
    /// Whether the window of an iPad is wide enough for a list and a text beside each other. It is
    /// measured around the tabs: inside a column the system calls every width compact.
    @Entry var hasRoom = false
    /// Opens a place in the column beside a list. Nothing where a list leads on by itself.
    @Entry var opensBeside: OpensBeside?
    /// Leaves the text that fills the column beside a list, where there is no page to go back to.
    @Entry var closes: ClosesBeside?
    /// The first page of a place in the sidebar, where the same page in the account's sheet has a page
    /// before it.
    @Entry var isFirstPage = false
}

/// What the two do, told apart by their tab, so that a list is not drawn again for them.
struct OpensBeside: Equatable {
    let tab: Standing.Tab
    let standing: Standing

    static func == (one: Self, other: Self) -> Bool { one.tab == other.tab }

    func callAsFunction(_ place: LibraryPlace) { standing.open(place, on: tab) }
}

struct ClosesBeside: Equatable {
    let tab: Standing.Tab
    let standing: Standing

    static func == (one: Self, other: Self) -> Bool { one.tab == other.tab }

    func callAsFunction() { standing[tab] = [] }
}

extension View {
    /// Says whether there is room for two columns.
    func measuresRoom() -> some View { modifier(Room()) }

    /// The tabs as the system has them on an iPad: a bar at the top, or a sidebar.
    @ViewBuilder func asSidebar() -> some View {
        if ThisDevice.isPad {
            tabViewStyle(.sidebarAdaptable).tabViewSidebarBottomBar { SidebarAccount() }
        } else {
            self
        }
    }

    /// The title of a tab's first page: beside what the list offers, and on a line of its own where the
    /// tabs are at the top too, which leave it no room. Not over a switch (`switchBar`): the hard edge
    /// over the switch would lie over such a title too, so a place with a switch and no second column has
    /// a `heading`.
    func tabTitle(isInline: Bool = false, hasSwitch: Bool = false) -> some View {
        modifier(TabTitle(isInline: isInline, hasSwitch: hasSwitch))
    }

    /// The title of a page that is in the account's sheet and in the sidebar, where it is a heading.
    func placeTitle(_ words: String) -> some View { modifier(PlaceTitle(words: words)) }

    /// The name of a place that has an iPad's whole window to itself, in line with its rows
    /// (`readableRows`). The bar's own title starts at the edge of the window, and goes missing
    /// where the tabs are at the top. Over a switch it goes into the switch's bar (`switchBar`).
    @ViewBuilder func heading(_ words: String, isShown: Bool) -> some View {
        if ThisDevice.isPad {
            withoutBarTitle(isShown)
                .safeAreaBar(edge: .top, spacing: 0) { if isShown { Heading(words: words) } }
        } else {
            self
        }
    }

    /// For a page that has a heading. Only a title in the middle of the bar is taken away.
    @ViewBuilder func withoutBarTitle(_ isRemoved: Bool) -> some View {
        if ThisDevice.isPad { toolbar(removing: isRemoved ? .title : nil) } else { self }
    }

    /// The account's sheet is a list as long as the screen, and a sheet of the usual height shows half.
    @ViewBuilder func tallSheet() -> some View {
        if ThisDevice.isPad { presentationSizing(TallSheet()) } else { self }
    }

    /// Rows and words as wide as they are read well, in the middle of a wide window.
    func readableRows() -> some View { modifier(ReadableRows()) }

    /// A page that has the phone's whole screen puts the tab bar away. Beside a list it does not: the
    /// bar is then over both.
    func putsTabBarAway(_ isAway: Bool = true) -> some View { modifier(TabBarAway(isAway: isAway)) }

    /// What a button opens over the page, in a popover beside the button where there is room.
    @ViewBuilder func popoverBeside<Content: View>(
        _ isPresented: Binding<Bool>, @ViewBuilder content: @escaping () -> Content
    ) -> some View {
        if ThisDevice.isPad {
            popover(isPresented: isPresented) {
                content().frame(minWidth: 400, idealWidth: 420, minHeight: 520, idealHeight: 720)
            }
        } else {
            self
        }
    }
}

private struct Room: ViewModifier {
    @Environment(\.horizontalSizeClass) private var width

    func body(content: Content) -> some View {
        content
            .environment(\.hasRoom, ThisDevice.isPad && width == .regular)
            #if DEBUG
                .task { Self.narrow() }
            #endif
    }
}

#if DEBUG
    extension Room {
        /// The tests cannot drag a window to another size, so `-narrow YES` gives it a third of the
        /// screen, and what the system then says of its width.
        fileprivate static func narrow() {
            guard UserDefaults.standard.bool(forKey: "narrow") else { return }
            for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
                for window in scene.windows {
                    window.traitOverrides.horizontalSizeClass = .compact
                    window.frame.size.width = 400
                }
            }
        }
    }
#endif

struct Heading: View {
    let words: String

    var body: some View {
        Text(words)
            .font(.placeTitle)
            .foregroundStyle(Ink.ink)
            .accessibilityAddTraits(.isHeader)
            .padding(.horizontal, Theme.margin)
            .padding(.vertical, 4)
            .frame(maxWidth: Theme.readable, alignment: .leading)
            .frame(maxWidth: .infinity)
    }
}

/// As wide as the system's own, and as high as the screen lets it be.
private struct TallSheet: PresentationSizing {
    func proposedSize(for root: PresentationSizingRoot, context: PresentationSizingContext)
        -> ProposedViewSize
    {
        ProposedViewSize(width: 580, height: 1100)
    }
}

private struct ReadableRows: ViewModifier {
    @State private var side: CGFloat = 0

    func body(content: Content) -> some View {
        if ThisDevice.isPad {
            // Room beside the rows and not a margin of the list: that is counted from the edge of the
            // window, which the sidebar lies over.
            content
                .safeAreaPadding(.horizontal, side)
                .onGeometryChange(for: CGFloat.self) {
                    $0.size.width
                } action: { width in
                    side = max(0, (width - Theme.readable) / 2)
                }
        } else {
            content
        }
    }
}

private struct TabTitle: ViewModifier {
    let isInline: Bool
    let hasSwitch: Bool
    @Environment(\.hasRoom) private var hasRoom

    func body(content: Content) -> some View {
        content.toolbarTitleDisplayMode(isInline ? .inline : hasRoom && !hasSwitch ? .large : .inlineLarge)
    }
}

private struct PlaceTitle: ViewModifier {
    let words: String
    @Environment(\.hasRoom) private var hasRoom
    @Environment(\.isFirstPage) private var isFirstPage

    func body(content: Content) -> some View {
        content
            .navigationTitle(words)
            .navigationBarTitleDisplayMode(.inline)
            .heading(words, isShown: hasRoom && isFirstPage)
    }
}

private struct TabBarAway: ViewModifier {
    let isAway: Bool
    @Environment(\.hasRoom) private var hasRoom

    func body(content: Content) -> some View {
        content.toolbarVisibility(isAway && !hasRoom ? .hidden : .automatic, for: .tabBar)
    }
}

/// A place of the account's sheet as a place of the sidebar.
struct SidebarPlace: View {
    let place: MorePlace
    @State private var path = NavigationPath()

    var body: some View {
        NavigationStack(path: $path) {
            place.screen
                .environment(\.isFirstPage, true)
                .reportsBars()
                .navigationDestination(for: MorePlace.self) { $0.screen }
                .libraryPlaces()
        }
    }
}

/// The way to the account at the foot of the sidebar.
struct SidebarAccount: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        Button {
            app.showsAccount = true
        } label: {
            Label(app.me?.name ?? String(localized: "Account"), systemImage: "person.crop.circle")
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, Theme.margin)
        .accessibilityLabel("Account")
    }
}
