import SwiftUI

/// Asks, between signing in and the library, whether what the member saves may be sent to the
/// companies whose models read it. Nothing of the library is read or sent until they said yes.
struct PermissionView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        NavigationStack {
            Form {
                CompanyRows(
                    words:
                        String(
                            localized:
                                "Ink & Wit uses AI to summarise what you save, link it, find it again and answer your questions. For that it sends parts of your library to these companies."
                        )
                )
                Section {
                    WebRow(.privacy)
                } footer: {
                    Text("You can take this back at any time, in your account.").groupWords()
                }
                .raisedRows()
            }
            .foregroundStyle(Ink.ink)
            .onPaper()
            // Rows never show through around the buttons.
            .scrollEdgeEffectStyle(.hard, for: .bottom)
            .navigationTitle("AI and your library")
            .navigationBarTitleDisplayMode(.large)
            .safeAreaBar(edge: .bottom) {
                VStack(spacing: 12) {
                    Button {
                        app.allow()
                    } label: {
                        Text("Allow").onFill().frame(maxWidth: .infinity)
                    }
                    .prominentGlass()
                    SignOutButton(
                        words: String(localized: "Don’t allow, sign out"), isDestructive: false, asks: false
                    )
                    .buttonStyle(.glass)
                }
                .controlSize(.large)
                .padding(.horizontal, Theme.margin)
                .padding(.vertical, 12)
            }
        }
    }
}

/// The same list later, with the way to take the permission back.
struct PermissionScreen: View {
    var body: some View {
        Form {
            CompanyRows(
                words: String(
                    localized: "You allowed Ink & Wit to send parts of your library to these companies."))
            Section {
                SignOutButton(words: String(localized: "Take back and sign out"), sends: false)
            } footer: {
                Text(
                    "Ink & Wit does not work without them, so taking it back signs this \(ThisDevice.name) out. What you saved stays in your library. To have it deleted, delete your account under Membership."
                )
                .groupWords()
            }
            .raisedRows()
        }
        .foregroundStyle(Ink.ink)
        .onPaper()
        .navigationTitle(MembershipPart.ai.words)
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct CompanyRows: View {
    /// What the list is about, over it.
    let words: String

    var body: some View {
        Section {
            ForEach(Company.all) { company in
                VStack(alignment: .leading, spacing: 4) {
                    Text(company.name).font(.rowTitle).foregroundStyle(Ink.ink)
                    Text(company.gets).font(.meta).foregroundStyle(Ink.inkMuted)
                }
                .accessibilityElement(children: .combine)
            }
        } header: {
            Text(words)
                .font(.body).foregroundStyle(Ink.ink).textCase(nil)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 8)
        }
        .raisedRows()
    }
}

/// Signs out, and asks first: the library leaves the phone with it, and so does what was done
/// offline and could not be sent.
struct SignOutButton: View {
    var words = String(localized: "Sign out")
    var isDestructive = true
    /// Whether what was done offline is sent on the way out.
    var sends = true
    /// Whether it asks also when nothing would be lost.
    var asks = true

    @Environment(AppModel.self) private var app
    @State private var isLeaving = false
    @State private var isAsking = false
    @State private var unsaved = 0

    var body: some View {
        Button(role: isDestructive ? .destructive : nil) {
            isLeaving = true
            Task {
                unsaved = await app.stillWaiting(sending: sends)
                if unsaved == 0, !asks { await app.signOut() } else { isAsking = true }
            }
        } label: {
            HStack(spacing: 8) {
                Text(words)
                if isLeaving, !isAsking { ProgressView() }
            }
            .frame(maxWidth: isDestructive ? nil : .infinity)
        }
        // Before the alert, whose own buttons would be disabled with it.
        .disabled(isLeaving)
        .alert(question, isPresented: $isAsking) {
            Button(unsaved == 0 ? "Sign out" : "Sign out and delete", role: .destructive) {
                Task { await app.signOut() }
            }
            Button("Stay signed in", role: .cancel) { isLeaving = false }
        } message: {
            Text(
                unsaved == 0
                    ? "Your library leaves this \(ThisDevice.name) and stays in your account."
                    : "Ink & Wit saves them when you open it with a connection.")
        }
        .foregroundStyle(isDestructive ? Ink.danger : Ink.ink)
    }

    private var question: String {
        switch unsaved {
        case 0: String(localized: "Sign out on this \(ThisDevice.name)?")
        case 1: String(localized: "Something you did offline is not saved yet.")
        default: String(localized: "\(unsaved) things you did offline are not saved yet.")
        }
    }
}
