import AuthenticationServices
import SwiftUI

/// The first page: the membership card before it is anybody's, what the app is, and the way in
/// (decision 1360), with one for somebody new while anybody can make an account (decision 1365).
struct SignInView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.webAuthenticationSession) private var browser
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var phase
    /// Which button is at work.
    @State private var busy: Entrance?
    /// Whether anybody can make an account. Nil until the API has said so: nothing is promised.
    @State private var takesNew: Bool?
    @State private var error: String?

    private enum Entrance { case signIn, create }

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
        // Asked again when the app is opened again: the door can have opened or closed since, or the
        // connection be back.
        .task(id: phase) {
            guard phase == .active, let offer = try? await app.api.signInOffer() else { return }
            withAnimation(.smooth) { takesNew = offer.signUp }
        }
    }

    private var words: some View {
        VStack(spacing: 12) {
            Text("Read widely.\nThink for yourself.")
                .font(.display(30, .extraBold, relativeTo: .title))
                .foregroundStyle(Ink.ink)
                .accessibilityAddTraits(.isHeader)
            // What Ink & Wit is, in one line (decision 1955): the first words a newcomer from the
            // store reads, and the same as on the web's sign-in card.
            Text(
                "A library with a Librarian that compiles what you read into a cited encyclopedia."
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
                Task { await enter(.signIn) }
            } label: {
                Text(busy == .signIn ? "Signing in…" : "Sign in").frame(maxWidth: .infinity)
            }
            .buttonStyle(FilledButton(fill: Ink.pink, words: Ink.onPink))
            .disabled(busy != nil)
            if takesNew == true {
                Button {
                    Task { await enter(.create) }
                } label: {
                    Text("Create an account").frame(maxWidth: .infinity)
                }
                .buttonStyle(PaleButton())
                .disabled(busy != nil)
            } else if takesNew == false {
                VStack(spacing: 0) {
                    Text("New accounts are closed at the moment.")
                        .font(.meta)
                        .foregroundStyle(Ink.inkMuted)
                    link(String(localized: "Ask for an invitation"), to: SitePage.requestSlip)
                }
            }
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
            link(page.words, to: page.address)
        }
    }

    private func link(_ words: String, to address: URL) -> some View {
        Button(words) { openURL(address, prefersInApp: true) }
            .buttonStyle(.plain)
            .font(.meta)
            .foregroundStyle(Ink.link)
            .frame(minHeight: 44)
            .contentShape(.rect)
            .accessibilityRemoveTraits(.isButton)
            .accessibilityAddTraits(.isLink)
    }

    private func enter(_ entrance: Entrance) async {
        busy = entrance
        error = nil
        defer { busy = nil }
        do {
            try await app.signIn(with: browser, asNew: entrance == .create)
        } catch {
            self.error = error.localizedDescription
        }
    }
}
