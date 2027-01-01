import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// The pages of a PDF as pictures, drawn by the system away from the screen's own work. The
/// reader's page lays the words over them, as the web app does.
actor PDFPages {
    private let document: CGPDFDocument
    nonisolated let count: Int
    private nonisolated static let widest = 2_400
    /// The longest side of a part, in pixels.
    private nonisolated static let longest: CGFloat = 4_600

    init?(_ file: Data) {
        guard let source = CGDataProvider(data: file as CFData),
            let document = CGPDFDocument(source), document.numberOfPages > 0,
            document.isUnlocked
        else { return nil }
        self.document = document
        count = document.numberOfPages
    }

    /// One page as a JPEG this many pixels wide, on white, turned the way the page says. With `part`,
    /// in shares of the page from its top left corner, only that much of it is drawn, as it is on a
    /// page of that width: so an enlarged page is sharp, and takes no more room than the screen does.
    func picture(of index: Int, width: Int, part: CGRect? = nil) -> Data? {
        guard index >= 0, let page = document.page(at: index + 1) else { return nil }
        let box = page.getBoxRect(.cropBox).intersection(page.getBoxRect(.mediaBox))
        guard box.width > 0, box.height > 0 else { return nil }
        let isOnItsSide = page.rotationAngle % 180 != 0
        let size = isOnItsSide ? CGSize(width: box.height, height: box.width) : box.size
        let all = CGRect(x: 0, y: 0, width: 1, height: 1)
        let part = (part ?? all).intersection(all)
        guard part.width > 0, part.height > 0 else { return nil }
        let isWhole = part == all
        var scale = CGFloat(isWhole ? min(max(width, 1), Self.widest) : width) / size.width
        if !isWhole {
            let longest = max(size.width * part.width, size.height * part.height) * scale
            scale *= min(1, Self.longest / longest)
        }
        let width = Int((size.width * part.width * scale).rounded())
        let height = Int((size.height * part.height * scale).rounded())
        // A page as long as a scroll has no picture a phone could hold.
        guard width > 0, height > 0, height <= Self.widest * 6,
            let context = CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { return nil }
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.interpolationQuality = .high
        // The context counts from the bottom, the part from the top.
        context.translateBy(
            x: -part.minX * size.width * scale, y: -(1 - part.maxY) * size.height * scale)
        context.scaleBy(x: scale, y: scale)
        context.concatenate(
            page.getDrawingTransform(
                .cropBox, rect: CGRect(origin: .zero, size: size), rotate: 0,
                preserveAspectRatio: true))
        context.drawPDFPage(page)
        return context.makeImage().flatMap(Self.jpeg)
    }

    private nonisolated static func jpeg(_ image: CGImage) -> Data? {
        let data = NSMutableData()
        guard
            let file = CGImageDestinationCreateWithData(
                data as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil)
        else { return nil }
        let quality = [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary
        CGImageDestinationAddImage(file, image, quality)
        return CGImageDestinationFinalize(file) ? data as Data : nil
    }
}
