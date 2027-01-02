import ImageIO
import SwiftUI

/// A picture of a text that was pressed.
struct PressedPicture: Identifiable {
    /// As the text has it.
    var src: String
    var alt: String
    var id: String { src }
}

/// A picture of a text over the whole screen, to be enlarged, shared, and captured where there is
/// an item to keep it with.
struct PictureScreen: View {
    let picture: PressedPicture
    let page: ReaderPage
    /// Nothing for a text that is not in the library, or where a picture is a capture already.
    var capture: ((_ withNote: Bool) -> Void)?

    @Environment(\.dismiss) private var dismiss
    @State private var image: UIImage?
    @State private var isMissing = false

    var body: some View {
        NavigationStack {
            shown
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(uiColor: .systemBackground).ignoresSafeArea())
                .toolbar { bars }
        }
        .task { await load() }
    }

    @ViewBuilder private var shown: some View {
        if let image {
            ZoomView(image: image, alt: name) { dismiss() }.ignoresSafeArea()
        } else if isMissing {
            ContentUnavailableView {
                Label("The picture could not be loaded", systemImage: "photo")
            } actions: {
                Button("Try again") { Task { await load() } }
            }
        } else {
            ProgressView("Loading…")
        }
    }

    private var name: String { picture.alt.isEmpty ? String(localized: "Picture") : picture.alt }

    private func load() async {
        isMissing = false
        image = await page.picture(at: picture.src)
        isMissing = image == nil
    }

    @ToolbarContentBuilder private var bars: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button("Close", systemImage: "xmark", role: .close) { dismiss() }
                .barSign().keyboardShortcut(.cancelAction)
        }
        if let image {
            ToolbarItem(placement: .topBarTrailing) {
                let shared = Image(uiImage: image)
                ShareLink(item: shared, preview: SharePreview(name, image: shared)).barSign()
            }
        }
        if let capture {
            ToolbarItem(placement: .bottomBar) {
                Button("Capture and add note", systemImage: "square.and.pencil") { capture(true) }
                    .barSign()
            }
            ToolbarSpacer(.flexible, placement: .bottomBar)
            ToolbarItem(placement: .bottomBar) {
                Button {
                    capture(false)
                } label: {
                    Text("Capture").onFill()
                }
                .prominentGlass()
            }
        }
    }
}

extension UIImage {
    /// Made no larger than it can be looked at: a page may hold a picture of a hundred megapixels.
    nonisolated static func looked(at data: Data) async -> UIImage? {
        await Task.detached {
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 4096,
            ]
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
            else { return nil }
            return UIImage(cgImage: image)
        }.value
    }
}

/// The system's own zoom: pinch, press twice, drag. A swipe down closes what is not enlarged.
private struct ZoomView: UIViewRepresentable {
    let image: UIImage
    let alt: String
    let close: () -> Void

    func makeUIView(context: Context) -> PictureScroll {
        PictureScroll(image: image, alt: alt, close: close)
    }
    func updateUIView(_ view: PictureScroll, context: Context) {}
}

private final class PictureScroll: UIScrollView, UIScrollViewDelegate {
    private let picture: UIImageView
    private let close: () -> Void
    /// The size of the screen the picture was fitted to.
    private var fitted = CGSize.zero

    init(image: UIImage, alt: String, close: @escaping () -> Void) {
        picture = UIImageView(image: image)
        self.close = close
        super.init(frame: .zero)
        delegate = self
        contentInsetAdjustmentBehavior = .never
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        // What is see-through was drawn for a page that is white.
        picture.backgroundColor = .white
        picture.isAccessibilityElement = true
        picture.accessibilityLabel = alt
        picture.accessibilityTraits = .image
        addSubview(picture)
        let twice = UITapGestureRecognizer(target: self, action: #selector(pressedTwice))
        twice.numberOfTapsRequired = 2
        addGestureRecognizer(twice)
        let down = UISwipeGestureRecognizer(target: self, action: #selector(swipedDown))
        down.direction = .down
        addGestureRecognizer(down)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("made in code") }

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.size != fitted { fit() }
        picture.center = CGPoint(
            x: max(contentSize.width, bounds.width) / 2, y: max(contentSize.height, bounds.height) / 2)
    }

    private func fit() {
        guard let size = picture.image?.size, size.width > 0, size.height > 0, bounds.width > 0,
            bounds.height > 0
        else { return }
        fitted = bounds.size
        zoomScale = 1
        let scale = min(bounds.width / size.width, bounds.height / size.height)
        picture.frame.size = CGSize(width: size.width * scale, height: size.height * scale)
        contentSize = picture.frame.size
        // A sharp picture can be enlarged until each of its points is one of the text's.
        maximumZoomScale = max(3, 1 / scale)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

    @objc private func pressedTwice(_ press: UITapGestureRecognizer) {
        guard zoomScale == minimumZoomScale else {
            setZoomScale(minimumZoomScale, animated: true)
            return
        }
        let size = CGSize(width: bounds.width / 2.5, height: bounds.height / 2.5)
        let spot = press.location(in: picture)
        zoom(
            to: CGRect(
                origin: CGPoint(x: spot.x - size.width / 2, y: spot.y - size.height / 2), size: size),
            animated: true)
    }

    @objc private func swipedDown() {
        if zoomScale == minimumZoomScale { close() }
    }
}
