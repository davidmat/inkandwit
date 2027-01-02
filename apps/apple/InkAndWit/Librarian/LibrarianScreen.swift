import SwiftUI

/// The Librarian: its Bulletin, Chat and the Encyclopedia, with a switch between them on top.
struct LibrarianScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(LibrarianModel.self) private var librarian
    @Environment(\.hasRoom) private var hasRoom

    var body: some View {
        @Bindable var librarian = librarian
        @Bindable var standing = app.standing
        NavigationStack(path: $standing[.librarian]) {
            Group {
                switch librarian.place {
                case .bulletin: BulletinView()
                case .chat: ChatView()
                case .encyclopedia: EncyclopediaView()
                }
            }
            .switchBar(heading: hasRoom ? String(localized: "Librarian") : nil) {
                Picker("The Librarian's places", selection: $librarian.place) {
                    ForEach(LibrarianModel.Place.allCases) { Text($0.words).tag($0) }
                }
            }
            .onPaper()
            .navigationTitle("Librarian")
            .tabTitle(isInline: hasRoom, hasSwitch: true)
            .withoutBarTitle(hasRoom)
            .toolbar { LibraryToolbar() }
            .keys(keys)
            .libraryPlaces()
        }
    }

    private var keys: [Key: Keys.Act] {
        var keys: [Key: Keys.Act] = [:]
        for (key, place) in zip(Key.views, LibrarianModel.Place.allCases) {
            keys[key] = .init(words: place.words, isOn: place != librarian.place) { librarian.place = place }
        }
        return keys
    }
}
