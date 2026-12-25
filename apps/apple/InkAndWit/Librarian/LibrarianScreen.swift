import SwiftUI

/// The Librarian: its Bulletin, Chat and the Encyclopedia, with a switch between them on top.
struct LibrarianScreen: View {
    @Environment(LibrarianModel.self) private var librarian

    var body: some View {
        @Bindable var librarian = librarian
        NavigationStack {
            Group {
                switch librarian.place {
                case .bulletin: BulletinView()
                case .chat: ChatView()
                case .encyclopedia: EncyclopediaView()
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                Picker("The Librarian's places", selection: $librarian.place) {
                    ForEach(LibrarianModel.Place.allCases) { Text($0.words).tag($0) }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, Theme.margin)
                .padding(.vertical, 8)
                .background(Ink.paper)
            }
            .background(Ink.paper.color.ignoresSafeArea())
            .navigationTitle("Librarian")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { LibraryToolbar() }
            .libraryPlaces()
        }
    }
}
