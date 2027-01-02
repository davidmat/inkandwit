import StoreKit
import SwiftUI

extension View {
    /// Says over everything that the app is too old for the API, each time it is opened, until it is
    /// updated (decision 1391). The library on the phone can be read behind it.
    func updateScreen() -> some View { modifier(UpdateNeeded()) }
}

private struct UpdateNeeded: ViewModifier {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    @State private var isShown = false

    func body(content: Content) -> some View {
        content
            .fullScreenCover(isPresented: $isShown) { UpdateView() }
            .onChange(of: app.isTooOld, initial: true) { _, isTooOld in isShown = isTooOld }
            .onChange(of: phase) { _, phase in
                if phase == .background, app.isTooOld { isShown = true }
            }
    }
}

struct UpdateView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    var body: some View {
        ContentUnavailableView {
            Label("Update Ink & Wit", systemImage: "arrow.down.app")
        } description: {
            Text(words)
        } actions: {
            VStack(spacing: 12) {
                Button {
                    Task { openURL(await AppStorePlace.address) }
                } label: {
                    Text("Update").frame(maxWidth: .infinity)
                }
                .buttonStyle(FilledButton())
                Button {
                    dismiss()
                } label: {
                    Text(app.isSignedIn ? "Read what is on this \(ThisDevice.name)" : "Not now")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(PaleButton())
            }
            .frame(maxWidth: 340)
        }
        .foregroundStyle(Ink.ink)
        .onPaper()
    }

    private var words: String {
        let start = String(localized: "This version is too old to reach your library.\nThe new one is free.")
        let count = app.library.unsent
        guard app.isSignedIn, count > 0 else { return start }
        let waits =
            count == 1
            ? String(
                localized:
                    "1 change you made waits on this \(ThisDevice.name), and will be sent after the update.")
            : String(
                localized:
                    "\(count) changes you made wait on this \(ThisDevice.name), and will be sent after the update."
            )
        return "\(start) \(waits)"
    }
}

/// Where the new version is: TestFlight for who has the app from there, else the App Store.
private enum AppStorePlace {
    /// The app's number in App Store Connect.
    static let app = "6854380433"

    static var address: URL {
        get async {
            let isTest: Bool
            switch try? await AppTransaction.shared {
            case .verified(let bought), .unverified(let bought, _):
                isTest = bought.environment != .production
            case nil: isTest = false
            }
            return URL(
                string: isTest
                    ? "https://testflight.apple.com/v1/app/\(app)"
                    : "https://apps.apple.com/app/id\(app)")!
        }
    }
}
