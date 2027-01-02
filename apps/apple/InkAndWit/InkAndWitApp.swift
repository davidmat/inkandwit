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
                    let id = found.userInfo?[CSSearchableItemActivityIdentifier] as? String
                    Doorbell.shared.place = id.map(Findable.place)
                }
                .takesLinks()
                #if DEBUG
                    // The night's pictures: the tests cannot count on the simulator's own switch.
                    .preferredColorScheme(UserDefaults.standard.bool(forKey: "night") ? .dark : nil)
                #endif
        }
        .commands { InkCommands(app: model) }
        .backgroundTask(.appRefresh(Errand.name)) { [model] in await Errand.run(model) }
    }

    @ViewBuilder private var screen: some View {
        #if DEBUG
            // The share sheet's pictures: `-share saved` and the like (`ShareModel.demo`).
            if let model = ShareModel.demo {
                ShareScreen(model: model) {}
            } else if UserDefaults.standard.string(forKey: "widgets") != nil {
                GlanceGallery()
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
                Doorbell.shared.askedForInATest()
                return AppModel(
                    api: API(transport: demo), store: SessionStore(service: "demo"),
                    demo: true, demoIsSignedOut: DemoTransport.signUp != nil, kept: demoLibrary(), files: Files.temporary(),
                    phone: DemoPhone(), settings: settings, permission: permission)
            }
        #endif
        Faults.shared.start(Faults.settings)
        let model = AppModel(index: SystemIndex(), glances: .shared)
        SystemFaults.shared.follow(for: model)
        // Pressed while nobody is signed in, the control opens the first page and nothing is saved later.
        SaveCopiedIntent.run = {
            if model.isSignedIn, model.isAllowed { Doorbell.shared.way = .copied }
        }
        return model
    }

    #if DEBUG
        /// The demo library is gone with the app, but for a test that starts it again: `-stays new`
        /// begins one on the disk, and `-stays YES` goes on with it.
        private static func demoLibrary() -> Kept {
            guard let stays = UserDefaults.standard.string(forKey: "stays") else { return .inMemory() }
            let file = URL.temporaryDirectory.appending(path: "demo.sqlite")
            if stays == "new" {
                for end in ["", "-wal", "-shm"] {
                    try? FileManager.default.removeItem(atPath: file.path() + end)
                }
            }
            return .open(file)
        }
    #endif
}

struct RootView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        ZStack {
            if app.isSignedIn, !app.isAllowed {
                PermissionView().transition(.opacity)
            } else if app.isSignedIn {
                Tabs(library: app.library, standing: app.standing).id(app.member).transition(.opacity)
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
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    @Environment(\.undoManager) private var undoManager
    @Environment(\.horizontalSizeClass) private var width
    @State private var librarian: LibrarianModel
    /// What is shown was read since the app was last opened. Notification Centre or a call over the
    /// app is no reason to read all of it again.
    @State private var isFresh = false

    init(library: Library, standing: Standing) {
        let librarian = LibrarianModel(library: library)
        if let place = standing.librarian.flatMap(LibrarianModel.Place.init) { librarian.place = place }
        _librarian = State(wrappedValue: librarian)
    }

    var body: some View {
        @Bindable var app = app
        @Bindable var standing = app.standing
        TabView(selection: $standing.tab) {
            Tab("Reading", systemImage: "book", value: Standing.Tab.reading) {
                LibraryScreen(shelves: [.reading, .done, .stacks, .all]).reportsBars()
            }
            Tab("Reference", systemImage: "books.vertical", value: Standing.Tab.reference) {
                LibraryScreen(shelves: [.reference]).reportsBars()
            }
            Tab("Feeds", systemImage: "newspaper", value: Standing.Tab.periodicals) {
                PeriodicalsScreen().reportsBars()
            }
            Tab("Librarian", systemImage: "sparkles", value: Standing.Tab.librarian) {
                LibrarianScreen().reportsBars()
            }
            .badge(librarian.bulletin.fresh)
            Tab(value: Standing.Tab.search, role: .search) {
                SearchScreen().reportsBars()
            }
            // In a narrow window they would push Search out of the bar.
            if ThisDevice.isPad, width == .regular {
                TabSection("Library") {
                    Tab("Collections", systemImage: "square.stack", value: Standing.Tab.collections) {
                        SidebarPlace(place: .collections)
                    }
                    Tab("Writing desk", systemImage: "pencil.and.scribble", value: Standing.Tab.desk) {
                        SidebarPlace(place: .desk)
                    }
                    Tab("Deleted", systemImage: "trash", value: Standing.Tab.deleted) {
                        SidebarPlace(place: .deleted)
                    }
                }
                .tabPlacement(.sidebarOnly)
            }
        }
        .asSidebar()
        .listeningBar()
        .measuresRoom()
        .background { if ThisDevice.isPad { BareKeys() } }
        .background { VisitedPage(view: app.visits.view) }
        .environment(librarian)
        // The account's sheet and an item's details have their own, over what they cover.
        .overlay { if !app.showsAccount, !app.isCovered { NoticeOverBars() } }
        .sheet(isPresented: $app.isAdding) { AddSheet() }
        .sheet(isPresented: $app.showsAccount) {
            app.accountPlace = nil
        } content: {
            AccountSheet(library: app.library, at: app.accountPlace)
        }
        .onChange(of: width, initial: true) { _, now in
            guard ThisDevice.isPad else { return }
            app.hasSidebar = now == .regular
            guard now == .compact, let place = standing.tab.place else { return }
            standing.tab = .reading
            app.open(place, .reading)
        }
        .task(id: phase) {
            guard phase == .active, !isFresh else { return }
            if MorePlace.isAsked { app.showsAccount = true }
            app.followTheNetwork()
            await app.refresh()
            app.visit()
            if app.library.failure == nil { standing.check(in: app.library.kept) }
            // Its number of new cards stands on the tab and on the app's icon.
            await librarian.bulletin.load()
            if librarian.bulletin.failure == nil {
                app.notifications.show(badge: librarian.bulletin.fresh)
            }
            // Left before it was all read, it is read when the member is back.
            if !Task.isCancelled { isFresh = true }
        }
        .onChange(of: app.changes) { app.visit() }
        .onChange(of: librarian.bulletin.fresh) { _, fresh in
            app.notifications.show(badge: fresh)
        }
        .task(id: phase) {
            // The list comes first: a web view is made on the same thread that draws it.
            guard phase == .active, (try? await Task.sleep(for: .seconds(1))) != nil else { return }
            ReaderPage.prepare()
        }
        .onChange(of: phase, initial: true) { before, phase in
            if phase == .active {
                app.cameBack()
                standing.forget(in: app.library.kept)
            }
            guard phase == .background, before != phase else { return }
            app.left()
            standing.keep(librarian: librarian.place.rawValue, in: app.library.kept)
            Errand.ask()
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
        .modifier(WaysIn(librarian: librarian))
        // The last thing that can be undone is offered as the system offers it too: by a shake, and by
        // a swipe with three fingers (decision 1402).
        .onChange(of: app.notice?.id) {
            guard let notice = app.notice, notice.undo != nil, let undoManager else { return }
            undoManager.removeAllActions(withTarget: app)
            undoManager.registerUndo(withTarget: app) { $0.undo(notice) }
            undoManager.setActionName(notice.act)
        }
        .background { ShakeCatcher(notice: app.notice?.undo == nil ? nil : app.notice?.id) }
        .onChange(of: app.undone) { undoManager?.removeAllActions(withTarget: app) }
        // Signed out: nobody is there to read the answers any more.
        .onDisappear {
            undoManager?.removeAllActions(withTarget: app)
            librarian.chat.leave()
        }
    }
}

/// iOS offers to undo only where something is the first responder, and in a list nothing is. This is it
/// from the first notice with Undo on, unless a text field or a text is: theirs is not taken. It takes
/// no text, so no keyboard comes up. On an iPad it is from the start, so that a keyboard has
/// somebody to speak to.
private struct ShakeCatcher: UIViewRepresentable {
    let notice: UUID?

    final class Catcher: UIView {
        override var canBecomeFirstResponder: Bool { true }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if ThisDevice.isPad { takeWhatNobodyHas() }
        }

        func takeWhatNobodyHas() {
            // Not while SwiftUI is still drawing.
            Task {
                guard let window, !ShakeCatcher.hasFirstResponder(window) else { return }
                becomeFirstResponder()
            }
        }
    }

    func makeUIView(context: Context) -> Catcher {
        let view = Catcher()
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = false
        return view
    }

    func updateUIView(_ view: Catcher, context: Context) {
        if notice != nil { view.takeWhatNobodyHas() }
    }

    fileprivate static func hasFirstResponder(_ view: UIView) -> Bool {
        view.isFirstResponder || view.subviews.contains(where: hasFirstResponder)
    }
}

/// Leads where somebody asked to go from outside the app, over whatever was open there.
private struct WaysIn: ViewModifier {
    let librarian: LibrarianModel
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content
            .onChange(of: Doorbell.shared.way, initial: true) { _, way in
                guard let way else { return }
                Doorbell.shared.way = nil
                go(way)
            }
            // Search itself takes what is looked for.
            .onChange(of: Doorbell.shared.search, initial: true) { _, asked in
                guard asked != nil else { return }
                app.showsAccount = false
                app.go(to: .search, [])
            }
            .onChange(of: Doorbell.shared.place, initial: true) { _, place in
                guard let place else { return }
                Doorbell.shared.place = nil
                app.isAdding = false
                app.showsAccount = false
                // A page belongs to the Librarian; its list opens an item, and a Collection too.
                if case .page = place {
                    librarian.place = .encyclopedia
                    app.go(to: .librarian, [place])
                } else {
                    app.go(to: .reading, [place])
                }
            }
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
        case .search: app.go(to: .search, [])
        case .next: app.goHome()
        case .copied: Task { await app.saveCopied() }
        case .bulletin, .ask:
            librarian.place = way == .ask ? .chat : .bulletin
            app.go(to: .librarian, [])
            if way == .ask, let question = Doorbell.shared.takeQuestion() {
                Task { await librarian.chat.ask(question) }
            }
        }
    }
}
