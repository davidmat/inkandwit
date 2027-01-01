import AuthenticationServices
import SwiftUI

/// The welcome: the wordmark on the plate, and one button.
struct SignInView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.webAuthenticationSession) private var browser
    @State private var isBusy = false
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Image("Wordmark")
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: 260)
                    .accessibilityLabel("Ink & Wit")
                    .accessibilityAddTraits(.isHeader)
                Text("Read widely. Think for yourself.")
                    .font(.quote)
                    .foregroundStyle(Ink.inkReading)
                Button {
                    Task { await signIn() }
                } label: {
                    Text(isBusy ? "Signing in…" : "Sign in").frame(maxWidth: .infinity)
                }
                .buttonStyle(FilledButton(fill: Ink.pink, words: Ink.onPink))
                .disabled(isBusy)
                if let error {
                    Text(error).font(.meta).foregroundStyle(Ink.danger)
                }
                Text("Ink & Wit is by invitation. Open your invitation’s link first to make your account.")
                    .font(.meta)
                    .foregroundStyle(Ink.inkMuted)
                // Under each other where the words are set large.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 20) { pages }
                    VStack(alignment: .leading, spacing: 0) { pages }
                }
            }
            .padding(24)
            .risoCard()
            .frame(maxWidth: 420)
            .padding(24)
            .frame(maxWidth: .infinity)
            .containerRelativeFrame(.vertical, alignment: .center)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Halftone().ignoresSafeArea())
    }

    private var pages: some View {
        ForEach(SitePage.allCases) { page in
            Link(page.words, destination: page.address)
                .font(.meta)
                .foregroundStyle(Ink.link)
                .frame(minHeight: 44)
        }
    }

    private func signIn() async {
        isBusy = true
        error = nil
        defer { isBusy = false }
        do {
            try await app.signIn(with: browser)
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// The plate, printed with its dots.
struct Halftone: View {
    var body: some View {
        Canvas { context, size in
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .style(Ink.plate))
            var dots = Path()
            let step = 9.0
            for (row, y) in stride(from: 0, to: size.height, by: step).enumerated() {
                let shift = row.isMultiple(of: 2) ? 0 : step / 2
                for x in stride(from: shift, to: size.width, by: step) {
                    dots.addEllipse(in: CGRect(x: x, y: y, width: 2.4, height: 2.4))
                }
            }
            context.fill(dots, with: .color(.white.opacity(0.22)))
        }
        .accessibilityHidden(true)
    }
}
