import SwiftUI

/// Who is signed in, and what the tab bar has no place for: the Collections, the Writing desk,
/// what was deleted, the settings and Membership (decisions 1114 and 1361).
struct AccountSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var path: NavigationPath
    @State private var membership: MembershipModel

    init(library: Library, at place: MorePlace? = nil) {
        _path = State(wrappedValue: place.map { NavigationPath([$0]) } ?? MorePlace.first)
        _membership = State(wrappedValue: MembershipModel(library: library))
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                // Whose library this is. Not a row: a list clips one to its section's corners.
                Section {
                } header: {
                    Group {
                        if let card = membership.card { HoloCard(card: card) } else { noCard }
                    }
                    .cardRoom()
                    .frame(maxWidth: .infinity)
                    .textCase(nil)
                    .listRowInsets(EdgeInsets())
                }
                Group {
                    Section {
                        ForEach([MorePlace.collections, .desk, .deleted], id: \.self) { row($0) }
                    }
                    Section(named: String(localized: "Settings")) {
                        ForEach(membership.parts) { row(.part($0)) }
                        row(.phone)
                    }
                    Section {
                        row(.membership)
                        WebRow(String(localized: "Open the web app"), AppEnvironment.web)
                    }
                    Section {
                        SignOutButton()
                    } footer: {
                        Text(version).groupWords()
                    }
                }
                .raisedRows()
            }
            .foregroundStyle(Ink.ink)
            .onPaper()
            .navigationTitle("Account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", role: .close) { dismiss() }
                        .barSign().keyboardShortcut(.cancelAction)
                }
            }
            .navigationDestination(for: MorePlace.self) { $0.screen }
            .libraryPlaces()
        }
        .overlay(alignment: .bottom) { NoticeBar().padding(.bottom, 16) }
        .tallSheet()
        .task { await app.loadMe() }
        .task { await membership.load() }
    }

    private func row(_ place: MorePlace) -> some View {
        NavigationLink(value: place) { Label(place.words, systemImage: place.symbol) }
    }

    /// The card's own room until it was read once, so nothing moves when it comes.
    private var noCard: some View {
        RoundedRectangle(cornerRadius: 16)
            .fill(Ink.tint)
            .aspectRatio(1.586, contentMode: .fit)
            .frame(maxWidth: 460)
            .overlay {
                Text(app.me?.name ?? String(localized: "Your library")).font(.heading).foregroundStyle(
                    Ink.ink
                )
                .padding(Theme.margin)
            }
    }

    private var version: String {
        let info = Bundle.main.infoDictionary
        let short = info?["CFBundleShortVersionString"] as? String ?? ""
        let build = info?["CFBundleVersion"] as? String ?? ""
        return String(localized: "Version \(short) (\(build))")
    }
}
