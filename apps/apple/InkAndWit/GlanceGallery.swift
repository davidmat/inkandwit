#if DEBUG
    import SwiftUI
    import WidgetKit

    /// The widgets side by side, for the tests and the pictures: no test can put one on a Home Screen.
    /// `-widgets YES`.
    struct GlanceGallery: View {
        private static let none = Glance(next: [], unread: 0, card: nil, fresh: 0)

        var body: some View {
            ScrollView {
                VStack(spacing: 16) {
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
                    NextGlance(glance: .sample, family: .accessoryInline)
                }
                .padding(.vertical, 24)
                .frame(maxWidth: .infinity)
            }
            .background(Ink.tint)
        }

        private func small(_ view: some View) -> some View { sized(view, 158) }
        private func medium(_ view: some View) -> some View { sized(view, 332) }

        private func sized(_ view: some View, _ width: CGFloat) -> some View {
            view.padding(16).frame(width: width, height: 158)
                .background(Ink.paper, in: .rect(cornerRadius: 24))
        }
    }
#endif
