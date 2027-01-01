import CoreSpotlight
import SwiftUI

@main
struct InkAndWitApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var model = InkAndWitApp.start()

    init() { Theme.apply() }

    var body: some Scene {
        WindowGroup {
            screen
                .environment(model)
                .tint(Ink.ink.color)
                .onContinueUserActivity(CSSearchableItemActionType) { found in
                    guard let id = found.userInfo?[CSSearchableItemActivityIdentifier] as? String
                    else { return }
                    switch Findable.place(of: id) {
                    case .page(let id): Doorbell.shared.page = id
                    default: Doorbell.shared.item = id
                    }
                }
                #if DEBUG
                    // The night's pictures: the tests cannot count on the simulator's own switch.
                    .preferredColorScheme(UserDefaults.standard.bool(forKey: "night") ? .dark : nil)
                #endif
        }
    }

    @ViewBuilder private var screen: some View {
        #if DEBUG
            // The share sheet's pictures: `-share saved` and the like (`ShareModel.demo`).
            if let model = ShareModel.demo {
                ShareScreen(model: model) {}
            } else {
                RootView()
            }
        #else
            RootView()
        #endif
    }

    private static func start() -> AppModel {
        #if DEBUG
            if let demo = DemoTransport.asked() {
                let settings = DemoPhone.settings()
                let permission = Permission(settings: settings)
                // The tests and the pictures look at the question: `-asks YES`.
                if !UserDefaults.standard.bool(forKey: "asks") { permission.give() }
                return AppModel(
                    api: API(transport: demo), store: SessionStore(service: "demo"),
                    demo: true, kept: Kept.inMemory(), files: Files.temporary(),
                    phone: DemoPhone(), settings: settings, permission: permission)
            }
        #endif
        Faults.shared.start(Faults.settings)
        let model = AppModel(index: SystemIndex())
        SystemFaults.shared.follow(for: model)
        return model
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        ZStack {
            if app.isSignedIn, !app.isAllowed {
                PermissionView().transition(.opacity)
            } else if app.isSignedIn {
                Tabs(library: app.library).id(app.member).transition(.opacity)
            } else {
                SignInView().transition(.opacity)
            }
        }
        .updateScreen()
        .animation(.smooth, value: app.isSignedIn)
        .animation(.smooth, value: app.isAllowed)
    }
}

struct Tabs: View {
    enum Place: Hashable { case reading, reference, periodicals, librarian, search }

    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    @State private var place = Tabs.first
    @State private var librarian: LibrarianModel
    /// What is shown was read since the app was last opened. Notification Centre or a call over the
    /// app is no reason to read all of it again.
    @State private var isFresh = false

    init(library: Library) { _librarian = State(wrappedValue: LibrarianModel(library: library)) }

    var body: some View {
        @Bindable var app = app
        TabView(selection: $place) {
            Tab("Reading", systemImage: "book", value: Place.reading) {
                LibraryScreen(shelves: [.reading, .done, .stacks, .all])
            }
            Tab("Reference", systemImage: "books.vertical", value: Place.reference) {
                LibraryScreen(shelves: [.reference])
            }
            Tab("Feeds", systemImage: "newspaper", value: Place.periodicals) {
                PeriodicalsScreen()
            }
            Tab("Librarian", systemImage: "sparkles", value: Place.librarian) {
                LibrarianScreen()
            }
            .badge(librarian.bulletin.fresh)
            Tab(value: Place.search, role: .search) {
                SearchScreen()
            }
        }
        .listeningBar()
        .environment(librarian)
        // The account's sheet and an item's details have their own, over what they cover.
        .overlay(alignment: .bottom) {
            if !app.showsAccount, !app.isCovered {
                NoticeBar().padding(.bottom, app.listening == nil ? 64 : 124)
            }
        }
        .sheet(isPresented: $app.isAdding) { AddSheet() }
        .sheet(isPresented: $app.showsAccount) { AccountSheet(library: app.library) }
        .task(id: phase) {
            guard phase == .active, !isFresh else { return }
            if MorePlace.isAsked { app.showsAccount = true }
            app.followTheNetwork()
            await app.refresh()
            // Its number of new cards stands on the tab and on the app's icon.
            await librarian.bulletin.load()
            if librarian.bulletin.failure == nil {
                app.notifications.show(badge: librarian.bulletin.fresh)
            }
            // Left before it was all read, it is read when the member is back.
            if !Task.isCancelled { isFresh = true }
        }
        .onChange(of: librarian.bulletin.fresh) { _, fresh in
            app.notifications.show(badge: fresh)
        }
        .onChange(of: Doorbell.shared.way, initial: true) { _, way in
            guard let way else { return }
            Doorbell.shared.way = nil
            go(way)
        }
        .task(id: phase) {
            // The list comes first: a web view is made on the same thread that draws it.
            guard phase == .active, (try? await Task.sleep(for: .seconds(1))) != nil else { return }
            ReaderPage.prepare()
        }
        .onChange(of: phase) { _, phase in
            guard phase == .background else { return }
            isFresh = false
            ReaderPage.letGoOfReady()
            Task { await app.finish() }
        }
        .onReceive(
            NotificationCenter.default.publisher(
                for: UIApplication.didReceiveMemoryWarningNotification)
        ) { _ in
            ReaderPage.letGoOfReady()
            app.library.makeRoom()
        }
        .onChange(of: Doorbell.shared.item, initial: true) { _, item in
            guard item != nil else { return }
            app.isAdding = false
            app.showsAccount = false
            // Its list opens it.
            place = .reading
        }
        .onChange(of: Doorbell.shared.page, initial: true) { _, page in
            guard page != nil else { return }
            app.isAdding = false
            app.showsAccount = false
            // The Librarian's stack opens it.
            place = .librarian
        }
        // Signed out: nobody is there to read the answers any more.
        .onDisappear { librarian.chat.leave() }
    }

    private func go(_ way: WayIn) {
        let isCovered = app.showsAccount
        app.showsAccount = false
        if way != .add { app.isAdding = false }
        switch way {
        case .add:
            // One sheet comes only when the other is gone.
            Task {
                if isCovered { try? await Task.sleep(for: .seconds(0.6)) }
                app.isAdding = true
            }
        case .search: place = .search
        case .bulletin, .ask:
            librarian.place = way == .ask ? .chat : .bulletin
            place = .librarian
        }
    }

    /// The tests and the pictures open the app at a place.
    private static var first: Place {
        #if DEBUG
            switch UserDefaults.standard.string(forKey: "place") {
            case "reference": return .reference
            case "periodicals": return .periodicals
            case "librarian": return .librarian
            case "search": return .search
            default: break
            }
        #endif
        return .reading
    }
}
