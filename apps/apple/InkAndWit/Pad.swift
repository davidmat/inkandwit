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

private struct ReadableRows: ViewModifier {
    static let widest: CGFloat = 720
    @State private var side: CGFloat?

    func body(content: Content) -> some View {
        if ThisDevice.isPad {
            content
                .contentMargins(.horizontal, side, for: .scrollContent)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
                    let free = (width - Self.widest) / 2
                    side = free > Theme.margin ? free : nil
                }
        } else {
            content
        }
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
            Label(app.me?.name ?? "Account", systemImage: "person.crop.circle")
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, Theme.margin)
        .accessibilityLabel("Account")
    }
}
