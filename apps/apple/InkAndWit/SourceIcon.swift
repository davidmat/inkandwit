import SwiftUI
import UIKit

/// A source's own picture, as the web app shows it: its first letter until the picture is there, and
/// where there is none.
struct SourceIcon: View {
    let name: String
    let address: String?
    @ScaledMetric private var size: CGFloat
    @State private var found: UIImage?

    init(_ name: String, _ address: String?, size: CGFloat = 16) {
        self.name = name
        self.address = address
        _size = ScaledMetric(wrappedValue: size, relativeTo: .footnote)
    }

    var body: some View {
        ZStack {
            if let image = address.flatMap(SourceIcons.held) ?? found {
                // A black sign on nothing would be gone by night.
                Color.white
                Image(uiImage: image).resizable().scaledToFit()
            } else {
                Rectangle().fill(Ink.tint)
                Text(letter)
                    .font(.system(size: size * 0.6, weight: .bold))
                    .foregroundStyle(Ink.ink)
            }
        }
        .frame(width: size, height: size)
        .clipShape(.rect(cornerRadius: size / 4))
        .accessibilityHidden(true)
        .task(id: address) {
            found = nil
            if let address { found = await SourceIcons.read(address) }
        }
    }

    private var letter: String { name.trimmed.first.map { $0.uppercased() } ?? "·" }
}

/// The pictures of sources, asked from their sites as the pictures of a text are: without cookies.
/// They are in memory alone, so nothing on the phone says later what was followed, and none is
/// asked for where the member wants the connection spared.
enum SourceIcons {
    /// A podcast names the picture of its cover, which is large.
    private static let most = 5_000_000
    private static let side: CGFloat = 120

    private static let images = NSCache<NSString, UIImage>()
    private static var asked: [String: Task<UIImage?, Never>] = [:]
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.allowsConstrainedNetworkAccess = false
        configuration.timeoutIntervalForRequest = 20
        return URLSession(configuration: configuration)
    }()

    static func held(_ address: String) -> UIImage? { images.object(forKey: address as NSString) }

    /// Many rows ask for the same picture, which is read once.
    static func read(_ address: String) async -> UIImage? {
        if let image = held(address) { return image }
        if let task = asked[address] { return await task.value }
        guard let url = URL(string: address), url.scheme == "https" else { return nil }
        let task = Task { () -> UIImage? in
            guard let (data, answer) = try? await session.data(from: url) else {
                // Without a connection it is asked for again the next time.
                asked[address] = nil
                return nil
            }
            // What a site has no picture for is not asked again until the app starts anew.
            guard (answer as? HTTPURLResponse)?.statusCode == 200, data.count <= most,
                let image = UIImage(data: data)
            else { return nil }
            let scale = min(1, side / max(image.size.width, image.size.height, 1))
            let small = await image.byPreparingThumbnail(
                ofSize: CGSize(width: image.size.width * scale, height: image.size.height * scale))
            images.setObject(small ?? image, forKey: address as NSString)
            asked[address] = nil
            return small ?? image
        }
        asked[address] = task
        return await task.value
    }
}
