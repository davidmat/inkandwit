import SwiftUI

/// What the app keeps on this phone, how much room it takes, and a way to let go of it.
struct PhoneScreen: View {
    @Environment(AppModel.self) private var app
    @State private var room: KeptRoom?
    @State private var isAsking = false

    private var device: String { UIDevice.current.model }

    var body: some View {
        List {
            Group {
                if let room { kept(room) }
                KeptRecordings()
                Section(named: String(localized: "Read ahead")) {
                    Text(
                        "The newest \(Kept.textsAhead) texts in Reading and the newest \(Kept.textsAhead) unread entries of Feeds are read before you open them, so they are there without a connection. In Low Data Mode nothing is read ahead."
                    )
                    if app.library.isSparing {
                        Label("Low Data Mode is on", systemImage: "tortoise")
                    }
                }
            }
            .raisedRows()
        }
        .foregroundStyle(Ink.ink)
        .onPaper()
        .navigationTitle(MorePlace.phone.words)
        .navigationBarTitleDisplayMode(.inline)
        // Texts are read ahead while the page is open, and each counts at once.
        .task {
            while !Task.isCancelled {
                count()
                try? await Task.sleep(for: .seconds(2))
            }
        }
        .refreshable { count() }
    }

    @ViewBuilder private func kept(_ room: KeptRoom) -> some View {
        Section {
            row(String(localized: "Texts in the Library"), room.texts)
            row(String(localized: "Entries of Feeds"), room.entries)
            row(String(localized: "Encyclopedia pages"), room.pages)
            row(String(localized: "PDFs"), room.files)
            row(String(localized: "Pictures"), room.pictures)
            LabeledContent("Together", value: Self.size(room.bytes)).fontWeight(.semibold)
        } header: {
            GroupName(String(localized: "Kept to read without a connection"))
        }
        Section {
            Button("Remove kept files", role: .destructive) { isAsking = true }
                .foregroundStyle(room.isEmpty ? Ink.inkMuted : Ink.danger)
                .disabled(room.isEmpty)
                .confirmationDialog(
                    "Remove what is kept on this \(device)?", isPresented: $isAsking,
                    titleVisibility: .visible
                ) {
                    Button("Remove kept files", role: .destructive, action: remove)
                } message: {
                    Text("Without a connection you cannot read them until they were read again.")
                }
        } footer: {
            Text(
                "Your library, your highlights and notes, and changes that are not sent yet stay, and so do the recordings you kept. A text is read again when you open it, and the newest are read ahead again by themselves."
            )
            .groupWords()
        }
    }

    private func row(_ name: String, _ part: KeptRoom.Part) -> some View {
        LabeledContent {
            Text(part.count == 0 ? String(localized: "None") : Self.size(part.bytes))
        } label: {
            Text(name)
            if part.count > 0 { Text("\(part.count)") }
        }
    }

    private static func size(_ bytes: Int) -> String {
        Int64(bytes).formatted(.byteCount(style: .file))
    }

    private func remove() {
        Task {
            do {
                try await app.library.letGoOfWhatIsKept()
                app.notice = Notice(words: String(localized: "Removed."))
            } catch {
                app.say(error)
            }
            count()
        }
    }

    private func count() {
        let now = app.library.room()
        if now != room { room = now }
    }
}
