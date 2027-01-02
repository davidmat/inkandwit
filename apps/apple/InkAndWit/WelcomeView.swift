import SwiftUI

/// What a new member sees first: Reading while the library holds nothing, with the ways to fill it
/// (decision 1362). It is gone once anything is saved.
struct WelcomeView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(alignment: .leading, spacing: 28) {
            VStack(alignment: .leading, spacing: 8) {
                Text("Welcome to your library")
                    .font(.display(28, .extraBold, relativeTo: .title))
                    .foregroundStyle(Ink.ink)
                    .accessibilityAddTraits(.isHeader)
                // What comes of filling it, which is why a member came (decision 1960).
                Text(
                    "It is empty, and yours alone. Fill it, highlight what matters as you read, and the Librarian starts your Encyclopedia from it. There are three ways in."
                )
                .foregroundStyle(Ink.inkMuted)
            }
            way(
                "square.and.arrow.up", String(localized: "Share from another app"),
                String(localized: "In Safari or any other app, press Share and choose Ink & Wit."))
            way(
                "plus", String(localized: "Add it here"),
                String(localized: "Paste a link, or choose a PDF, an EPUB or a text."))
            way(
                "newspaper", String(localized: "Follow a feed"),
                String(localized: "Subscribe in Feeds, and keep what you like of each new piece."))
            Button {
                app.isAdding = true
            } label: {
                Text("Add a link or a file").frame(maxWidth: .infinity)
            }
            .buttonStyle(FilledButton(fill: Ink.pink, words: Ink.onPink))
        }
        .padding(.horizontal, Theme.margin)
        .padding(.vertical, 24)
        .frame(maxWidth: 460)
        .frame(maxWidth: .infinity)
        .scrolledIfLong()
    }

    private func way(_ symbol: String, _ name: String, _ words: String) -> some View {
        Beside(alignment: .top, spacing: 16) {
            Image(systemName: symbol)
                .font(.title2)
                .foregroundStyle(Ink.action)
                .frame(minWidth: 32)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(name).font(.rowTitle).foregroundStyle(Ink.ink)
                Text(words).font(.label).foregroundStyle(Ink.inkMuted)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}
