import SwiftUI

/// The share sheet's one page: what became of what was shared, and for a moment what can be done
/// with it. It closes by itself once something was saved and nothing is being chosen.
struct ShareScreen: View {
    let model: ShareModel
    let close: () -> Void

    private enum Place: Hashable { case collections, note }

    @State private var path: [Place] = []

    var body: some View {
        NavigationStack(path: $path) {
            ContentUnavailableView {
                Label {
                    Text(words)
                        #if DEBUG
                            .accessibilityValue(Text(verbatim: model.handed))
                        #endif
                } icon: {
                    sign
                }
            } description: {
                if model.state == .waiting {
                    Text(
                        model.waits > 1
                            ? "\(model.waits) things are on this \(ThisDevice.name), and are saved to your library when you next open Ink & Wit."
                            : "It is on this \(ThisDevice.name), and is saved to your library when you next open Ink & Wit."
                    )
                } else if let trouble = model.trouble {
                    Text(trouble).foregroundStyle(Ink.danger)
                }
            } actions: {
                if model.canFile { ways }
            }
            .onPaper()
            .navigationTitle("Ink & Wit")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                // Leaving ends the share sheet, and what it was still sending with it.
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", role: .close, action: close).barSign()
                }
            }
            .navigationDestination(for: Place.self) { place in
                switch place {
                case .collections: ShareCollections(model: model) { path = [] }
                case .note: ShareNote(model: model) { path = [] }
                }
            }
        }
        .sensoryFeedback(trigger: model.state) { _, now in
            switch now {
            case .saving: nil
            case .saved: .success
            case .waiting: .warning
            case .refused: .error
            }
        }
        .onChange(of: path) { if !path.isEmpty { model.isHeld = true } }
        .onChange(of: model.state) { AccessibilityNotification.Announcement(words).post() }
        // Who listens to the page hears what it offers before it goes.
        .task(id: model.pause) {
            guard var pause = model.pause else { return }
            if UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning { pause *= 5 }
            guard (try? await Task.sleep(for: pause)) != nil else { return }
            close()
        }
    }

    /// What can be done with what was saved, each with one press.
    private var ways: some View {
        VStack(spacing: 10) {
            if let shelf = model.otherShelf {
                way(
                    String(localized: "Move to \(shelf.place)"),
                    shelf == .reference ? "books.vertical" : "book"
                ) {
                    Task { await model.move(to: shelf) }
                }
            }
            way(String(localized: "Add to a Collection"), "folder") { path = [.collections] }
            if model.canNote { way(String(localized: "Add a note"), "square.and.pencil") { path = [.note] } }
        }
        .disabled(model.isFiling)
        .padding(.top, 16)
    }

    private func way(_ words: String, _ symbol: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) {
            Label(words, systemImage: symbol).frame(maxWidth: 260)
        }
        .buttonStyle(PaleButton())
    }

    @ViewBuilder private var sign: some View {
        switch model.state {
        case .saving: ProgressView().controlSize(.large)
        case .saved: Image(systemName: "checkmark.circle.fill").foregroundStyle(Ink.success)
        case .waiting: Image(systemName: "wifi.slash")
        case .refused: Image(systemName: "exclamationmark.circle")
        }
    }

    private var words: String {
        switch model.state {
        case .saving:
            model.count > 1
                ? String(localized: "Saving \(model.count) things…") : String(localized: "Saving…")
        case .saved(let words), .refused(let words): words
        case .waiting: String(localized: "No connection.")
        }
    }
}

/// The member's Collections: a press adds what was saved to one.
private struct ShareCollections: View {
    let model: ShareModel
    let back: () -> Void

    var body: some View {
        List {
            Group {
                if let trouble = model.trouble { Text(trouble).foregroundStyle(Ink.danger) }
                ForEach(model.collections ?? []) { collection in
                    Button(collection.name) {
                        Task {
                            await model.add(to: collection)
                            if model.trouble == nil { back() }
                        }
                    }
                    .foregroundStyle(Ink.ink)
                }
            }
            .raisedRows()
        }
        .disabled(model.isFiling)
        .onPaper()
        .overlay {
            if model.collections == nil, model.trouble == nil {
                ProgressView("Loading…")
            } else if model.collections?.isEmpty == true {
                ContentUnavailableView(
                    "No Collections yet", systemImage: "folder",
                    description: Text("You can make one in Ink & Wit."))
            }
        }
        .navigationTitle("Add to a Collection")
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.readCollections() }
    }
}

/// A note on what was saved.
private struct ShareNote: View {
    let model: ShareModel
    let back: () -> Void

    @State private var words = ""
    @FocusState private var isTyping: Bool

    var body: some View {
        Form {
            Section {
                TextField("Your note", text: $words, axis: .vertical)
                    .lineLimit(4...12)
                    .focused($isTyping)
            } footer: {
                if let trouble = model.trouble { Text(trouble).foregroundStyle(Ink.danger) }
            }
            .raisedRows()
        }
        .onPaper()
        .navigationTitle("Add a note")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Save", systemImage: "checkmark", role: .confirm) {
                    Task {
                        await model.note(words)
                        if model.trouble == nil { back() }
                    }
                }
                .disabled(words.trimmed.isEmpty || model.isFiling)
            }
        }
        .onAppear { isTyping = true }
    }
}
