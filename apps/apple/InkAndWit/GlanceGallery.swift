#if DEBUG
    import SwiftUI
    import WidgetKit

    /// The widgets side by side, for the tests and the pictures: no test can put one on a Home Screen.
    /// `-widgets YES`.
    struct GlanceGallery: View {
        private static let none = Glance(next: [], unread: 0, card: nil, fresh: 0)
        private static let long = Glance(
            next: (1...3).map {
                Glance.Text(
                    id: "\($0)", title: "A title that goes on for much longer than any widget has room for, \($0)",
                    site: "a-very-long-name-of-a-site.example.com", minutes: 124)
            },
            unread: 1234,
            card: String(repeating: "A card that says a good deal more than fits. ", count: 9), fresh: 1234)

        var body: some View {
            ScrollView {
                VStack(spacing: 16) {
                    NextGlance(glance: .sample, family: .accessoryInline)
                    HStack(spacing: 16) {
                        small(NextGlance(glance: .sample, family: .systemSmall))
                        small(BulletinGlance(glance: .sample, family: .systemSmall))
                    }
                    medium(NextGlance(glance: .sample, family: .systemMedium))
                    medium(BulletinGlance(glance: .sample, family: .systemMedium))
                    HStack(spacing: 16) {
                        small(NextGlance(glance: nil, family: .systemSmall))
                        small(NextGlance(glance: Self.none, family: .systemSmall))
                    }
                    HStack(spacing: 16) {
                        NextGlance(glance: .sample, family: .accessoryRectangular)
                            .frame(width: 160, height: 72)
                        NextGlance(glance: .sample, family: .accessoryCircular)
                            .frame(width: 72, height: 72)
                    }
                    HStack(spacing: 16) {
                        small(NextGlance(glance: Self.long, family: .systemSmall))
                        small(BulletinGlance(glance: Self.long, family: .systemSmall))
                    }
                    medium(NextGlance(glance: Self.long, family: .systemMedium))
                    medium(BulletinGlance(glance: Self.long, family: .systemMedium))
                    medium(NextGlance(glance: nil, family: .systemMedium))
                    medium(BulletinGlance(glance: Self.none, family: .systemMedium))
                }
                .padding(.vertical, 24)
                .frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(UserDefaults.standard.string(forKey: "widgets") == "end" ? .bottom : .top)
            .background(Ink.tint)
        }

        private func small(_ view: some View) -> some View { sized(view, 158) }
        private func medium(_ view: some View) -> some View { sized(view, 332) }

        private func sized(_ view: some View, _ width: CGFloat) -> some View {
            view.padding(16).frame(width: width, height: 158)
                .background(Ink.paperRaised, in: .rect(cornerRadius: 24))
        }
    }
#endif
