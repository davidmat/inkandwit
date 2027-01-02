import SwiftUI

extension API {
    /// Those the member sent, and how many more they can send.
    func invitations() async throws -> MyInvites { try await send("GET", ["invites"]) }

    func invite(_ email: String) async throws -> MyInvites {
        try await send("POST", ["invites"], body: ["email": email])
    }

    func withdraw(invitation id: String) async throws -> MyInvites {
        try await send("DELETE", ["invites", id])
    }
}

/// The member's invitations (docs/accounts.md): each is e-mailed, works once and comes back to them
/// when nobody used it.
@Observable
final class InvitationsModel {
    private let library: Library
    private(set) var mine: MyInvites?
    private(set) var failure: Failure?
    /// Why the last one was not sent or withdrawn.
    private(set) var refusal: String?
    private(set) var isBusy = false
    /// The address that is being typed. It stays when its invitation could not be sent.
    var typed = ""

    init(library: Library) {
        self.library = library
        mine = library.kept.last("invites", as: MyInvites.self)
    }

    var canSend: Bool { !isBusy && typed.trimmed.contains("@") }

    func load() async {
        do {
            let found = try await library.read("invites") { try await library.api.invitations() }
            failure = nil
            mine = found
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
    }

    /// Answers the address the invitation is on its way to, or nothing when it was not sent.
    func send() async -> String? {
        let email = typed.trimmed
        guard canSend else { return nil }
        guard
            await act(
                String(localized: "Sending an invitation needs a connection. Try again when you are online."),
                { try await $0.invite(email) })
        else { return nil }
        typed = ""
        return email
    }

    func withdraw(_ invite: MyInvite) async -> Bool {
        await act(
            String(localized: "Withdrawing an invitation needs a connection. Try again when you are online.")
        ) { try await $0.withdraw(invitation: invite.id) }
    }

    /// Both are asked of the API at once: a message to somebody is not sent hours later.
    private func act(_ offline: String, _ change: (API) async throws -> MyInvites) async -> Bool {
        guard !isBusy else { return false }
        isBusy = true
        refusal = nil
        defer { isBusy = false }
        do {
            mine = try await library.read("invites") { try await change(library.api) }
            return true
        } catch let failure as Failure {
            refusal =
                failure.isOffline
                ? offline : failure.words
        } catch {}
        return false
    }
}

extension MyInvites {
    var leftWords: String {
        switch left {
        case 0: String(localized: "You have no invitations left.")
        case 1: String(localized: "You have 1 invitation left.")
        default: String(localized: "You have \(left) invitations left.")
        }
    }
}

extension MyInvite {
    /// The web app's words. One that ran out since it was last read says so without a connection.
    func words(now: Double = milliseconds()) -> String {
        switch state {
        case .used: String(localized: "Joined")
        case .withdrawn: String(localized: "Withdrawn, and back with you")
        case .open where expiresAt > now: String(localized: "Open until \(Self.day(expiresAt))")
        default: String(localized: "Expired, and back with you")
        }
    }

    private static func day(_ time: Double) -> String {
        Date(timeIntervalSince1970: time / 1000).formatted(.dateTime.day().month(.wide))
    }
}

struct InvitationsScreen: View {
    @Environment(AppModel.self) private var app

    var body: some View { InvitationsPage(library: app.library) }
}

private struct InvitationsPage: View {
    @Environment(AppModel.self) private var app
    @State private var model: InvitationsModel

    init(library: Library) { _model = State(wrappedValue: InvitationsModel(library: library)) }

    var body: some View {
        Loaded(thing: model.mine, failure: model.failure, load: model.load) { mine in
            Form {
                Group {
                    sending(mine)
                    if !mine.invites.isEmpty {
                        Section(named: String(localized: "Invitations you sent")) {
                            ForEach(mine.invites) { row($0) }
                        }
                    }
                }
                .raisedRows()
            }
            .foregroundStyle(Ink.ink)
            .tint(Ink.action.color)
            .onPaper()
            .refreshable { await model.load() }
        }
        .navigationTitle(MorePlace.invitations.words)
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
    }

    private func sending(_ mine: MyInvites) -> some View {
        @Bindable var model = model
        return Section {
            if mine.left > 0 {
                TextField("E-mail address of the person you invite", text: $model.typed)
                    .textContentType(.emailAddress)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.send)
                    .onSubmit(send)
                Button("Send invitation", action: send).disabled(!model.canSend)
            }
            if let refusal = model.refusal { Text(refusal).foregroundStyle(Ink.danger) }
        } header: {
            GroupName(mine.leftWords)
        } footer: {
            Text(
                "An invitation is e-mailed to the address you give, with your name. It works once and stays open for 14 days; one that expires, or that you withdraw, comes back to you."
            )
            .groupWords()
        }
    }

    private func row(_ invite: MyInvite) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(invite.email)
            Text(invite.words()).font(.meta).foregroundStyle(Ink.inkMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) { withdraw(invite) }
        .contextMenu { withdraw(invite) }
    }

    @ViewBuilder private func withdraw(_ invite: MyInvite) -> some View {
        if invite.state == .open, invite.expiresAt > milliseconds() {
            Button("Withdraw", systemImage: "arrow.uturn.backward", role: .destructive) {
                Task {
                    if await model.withdraw(invite) {
                        app.notice = Notice(words: String(localized: "Withdrawn, and back with you."))
                    }
                }
            }
        }
    }

    private func send() {
        Task {
            if let email = await model.send() {
                app.notice = Notice(words: String(localized: "An invitation is on its way to \(email)."))
            }
        }
    }
}
