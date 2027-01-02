import SwiftUI

/// An address of the web app that the app has a screen for (decision 1403). The web app says the same
/// ones to iOS, which opens every other in the browser (`PATHS` in apps/web/app-links.ts).
enum AppLink: Equatable {
    case place(LibraryPlace), bulletin, chat

    init?(_ address: URL, web: URL = AppEnvironment.web) {
        guard address.scheme?.lowercased() == "https", let host = address.host()?.lowercased(),
            host == web.host()?.lowercased()
        else { return nil }
        let parts = address.pathComponents.filter { $0 != "/" }
        switch (parts.first, parts.count) {
        case ("items", 2): self = .place(.item(parts[1], at: Self.highlight(address.fragment())))
        case ("encyclopedia", 2): self = .place(.page(parts[1]))
        case ("collections", 2): self = .place(.collection(parts[1]))
        case ("bulletin", 1): self = .bulletin
        case ("chat", 1): self = .chat
        default: return nil
        }
    }

    /// The highlight a link to an item is about: `#highlight-<id>`.
    private static func highlight(_ fragment: String?) -> String? {
        let start = "highlight-"
        guard let fragment, fragment.hasPrefix(start), fragment.count > start.count else { return nil }
        return String(fragment.dropFirst(start.count))
    }

    /// Where the web app shows the same, for the member's other devices.
    static func address(of place: LibraryPlace, web: URL = AppEnvironment.web) -> URL? {
        switch place {
        case .item(let id, _): web.appending(path: "items").appending(component: id)
        case .page(let id): web.appending(path: "encyclopedia").appending(component: id)
        case .collection(let id): web.appending(path: "collections").appending(component: id)
        case .entry, .history, .changes: nil
        }
    }

    /// The name of what goes from one device to the next (`NSUserActivityTypes` in `Info.plist`).
    static let activity = "\(Bundle.main.bundleIdentifier ?? "app.inkandwit").reading"
}

extension View {
    /// Offers what is open to the member's other devices (Handoff). Its address is all they are given,
    /// so a Mac without the app opens it in the browser. Nothing is offered before it has a title.
    func handsOver(_ place: LibraryPlace, _ title: String?) -> some View {
        userActivity(AppLink.activity, isActive: title != nil) { activity in
            activity.title = title
            activity.webpageURL = AppLink.address(of: place)
            activity.isEligibleForHandoff = true
            // The library's own titles are in the phone's search already (`PhoneSearch`).
            activity.isEligibleForSearch = false
        }
    }

    /// Takes a link to the library that was pressed in another app, and what was open on another device.
    func takesLinks() -> some View {
        onOpenURL { Doorbell.shared.open($0) }
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { Doorbell.shared.open($0.webpageURL) }
            .onContinueUserActivity(AppLink.activity) { Doorbell.shared.open($0.webpageURL) }
    }
}

extension Doorbell {
    func open(_ address: URL?) {
        guard let address else { return }
        if address == GlanceLink.reading { return way = .next }
        switch AppLink(address) {
        case .place(let place): self.place = place
        case .bulletin: way = .bulletin
        case .chat: way = .ask
        case nil:
            // An app that opens a link to its own site is given the browser. Another app's address, and
            // the scheme of the sign-in, come to nothing here.
            guard webAddress(address.absoluteString) != nil, address.host() == AppEnvironment.web.host()
            else { return }
            UIApplication.shared.open(address)
        }
    }
}

#if DEBUG
    extension Doorbell {
        /// The tests cannot press a link in another app, nor speak to Siri: `-link <address>` and
        /// `-question <words>`.
        func askedForInATest() {
            let asked = UserDefaults.standard
            if let link = asked.string(forKey: "link").flatMap(URL.init) { open(link) }
            if asked.string(forKey: "copied") != nil { way = .copied }
            if let question = asked.string(forKey: "question") { ask(question) }
        }
    }
#endif
