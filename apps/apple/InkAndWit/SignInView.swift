import AuthenticationServices
import SwiftUI

/// The first page: the membership card before it is anybody's, what the app is, and one button
/// (decision 1360).
struct SignInView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.webAuthenticationSession) private var browser
    @Environment(\.openURL) private var openURL
    @State private var isBusy = false
    @State private var error: String?

    var body: some View {
        GeometryReader { room in
            ScrollView {
                VStack(spacing: 28) {
                    Spacer(minLength: 0)
                    HoloCard(card: .blank).cardRoom().frame(maxWidth: 380)
                    words
                    Spacer(minLength: 0)
                    entrance
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
                .frame(maxWidth: 460)
                .frame(maxWidth: .infinity, minHeight: room.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(Ink.paper.color.ignoresSafeArea())
    }

    private var words: some View {
        VStack(spacing: 12) {
            Text("Read widely.\nThink for yourself.")
                .font(.display(30, .extraBold, relativeTo: .title))
                .foregroundStyle(Ink.ink)
                .accessibilityAddTraits(.isHeader)
            Text(
                "A library for all you want to come back to, and a Librarian who keeps it."
            )
            .foregroundStyle(Ink.inkMuted)
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
    }

    private var entrance: some View {
        VStack(spacing: 12) {
            if let error {
                Text(error).font(.label).foregroundStyle(Ink.danger)
            } else if Doorbell.shared.place != nil {
                Text("Sign in to open that link.").font(.label).foregroundStyle(Ink.ink)
            } else if app.hasEnded {
                Text("Your sign-in has ended. Sign in again to open your library.")
                    .font(.label).foregroundStyle(Ink.ink)
            }
            Button {
                Task { await signIn() }
            } label: {
                Text(isBusy ? "Signing in…" : "Sign in").frame(maxWidth: .infinity)
            }
            .buttonStyle(FilledButton(fill: Ink.pink, words: Ink.onPink))
            .disabled(isBusy)
            Text("New here? Press Sign in. While sign-up is open, you can create an account there.")
                .font(.meta)
                .foregroundStyle(Ink.inkMuted)
            // Under each other where the words are set large.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 20) { pages }
                VStack(spacing: 0) { pages }
            }
        }
        .multilineTextAlignment(.center)
    }

    private var pages: some View {
        ForEach(SitePage.allCases) { page in
            Button(page.words) { openURL(page.address, prefersInApp: true) }
                .buttonStyle(.plain)
                .font(.meta)
                .foregroundStyle(Ink.link)
                .frame(minHeight: 44)
                .contentShape(.rect)
                .accessibilityRemoveTraits(.isButton)
                .accessibilityAddTraits(.isLink)
        }
    }

    private func signIn() async {
        isBusy = true
        error = nil
        defer { isBusy = false }
        do {
            try await app.signIn(with: browser)
        } catch {
            self.error = error.localizedDescription
        }
    }
}
