import SwiftUI

/// Asks, between signing in and the library, whether what the member saves may be sent to the
/// companies whose models read it. Nothing of the library is read or sent until they said yes.
struct PermissionView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(
                        "Ink & Wit uses AI to summarise what you save, link it, find it again and answer your questions. For that it sends parts of your library to these companies."
                    )
                    .listRowBackground(Color.clear)
                }
                CompanyRows()
                Section {
                    Link("Privacy policy", destination: SitePage.privacy.address).rowAction()
                } footer: {
                    Text("You can take this back at any time, under Membership.").groupWords()
                }
                .raisedRows()
            }
            .foregroundStyle(Ink.ink)
            .onPaper()
            // Rows never show through around the buttons.
            .scrollEdgeEffectStyle(.hard, for: .bottom)
            .navigationTitle("AI and your library")
            .navigationBarTitleDisplayMode(.inline)
            .safeAreaBar(edge: .bottom) {
                VStack(spacing: 12) {
                    Button {
                        app.allow()
                    } label: {
                        Text("Allow").onFill().frame(maxWidth: .infinity)
                    }
                    .prominentGlass()
                    SignOutButton(words: "Don’t allow, sign out", isDestructive: false)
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
            Section {
                Text("You allowed Ink & Wit to send parts of your library to these companies.")
                    .listRowBackground(Color.clear)
            }
            CompanyRows()
            Section {
                SignOutButton(words: "Take back and sign out", sends: false)
            } footer: {
                Text(
                    "Ink & Wit does not work without them, so taking it back signs this iPhone out. What you saved stays in your library. To have it deleted, delete your account under Membership."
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
    var body: some View {
        Section {
            ForEach(Company.all) { company in
                VStack(alignment: .leading, spacing: 4) {
                    Text(company.name).font(.rowTitle).foregroundStyle(Ink.ink)
                    Text(company.gets).font(.meta).foregroundStyle(Ink.inkMuted)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .raisedRows()
    }
}

/// Signs out, and asks first when something done offline would be lost with it.
struct SignOutButton: View {
    var words = "Sign out"
    var isDestructive = true
    /// Whether what was done offline is sent on the way out.
    var sends = true

    @Environment(AppModel.self) private var app
    @State private var isLeaving = false
    @State private var unsaved = 0

    var body: some View {
        Button(role: isDestructive ? .destructive : nil) {
            isLeaving = true
            Task {
                unsaved = await app.stillWaiting(sending: sends)
                if unsaved == 0 { await app.signOut() }
            }
        } label: {
            Text(words).frame(maxWidth: isDestructive ? nil : .infinity)
        }
        .alert(
            unsaved == 1
                ? "Something you did offline is not saved yet."
                : "\(unsaved) things you did offline are not saved yet.",
            isPresented: Binding(get: { unsaved > 0 }, set: { if !$0 { unsaved = 0 } })
        ) {
            Button("Sign out and delete", role: .destructive) { Task { await app.signOut() } }
            Button("Stay signed in", role: .cancel) { isLeaving = false }
        } message: {
            Text("Ink & Wit saves them when you open it with a connection.")
        }
        .foregroundStyle(isDestructive ? Ink.danger : Ink.ink)
        .disabled(isLeaving)
    }
}
