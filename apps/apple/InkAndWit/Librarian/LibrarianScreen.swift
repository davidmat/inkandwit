import SwiftUI

/// The Librarian: its Bulletin, Chat and the Encyclopedia, with a switch between them on top.
struct LibrarianScreen: View {
    @Environment(LibrarianModel.self) private var librarian
    @State private var path = NavigationPath()

    var body: some View {
        @Bindable var librarian = librarian
        NavigationStack(path: $path) {
            Group {
                switch librarian.place {
                case .bulletin: BulletinView()
                case .chat: ChatView()
                case .encyclopedia: EncyclopediaView()
                }
            }
            .switchBar {
                Picker("The Librarian's places", selection: $librarian.place) {
                    ForEach(LibrarianModel.Place.allCases) { Text($0.words).tag($0) }
                }
            }
            .onPaper()
            .navigationTitle("Librarian")
            .toolbarTitleDisplayMode(.inlineLarge)
            .toolbar { LibraryToolbar() }
            .libraryPlaces()
        }
        // A page that was found in the iPhone's own search.
        .onChange(of: Doorbell.shared.page, initial: true) { _, page in
            guard let page else { return }
            Doorbell.shared.page = nil
            librarian.place = .encyclopedia
            path = NavigationPath([LibraryPlace.page(page)])
        }
    }
}
