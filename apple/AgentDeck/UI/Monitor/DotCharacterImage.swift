import SwiftUI
import ImageIO

extension DotAppearance {
    /// The card and the RealityKit decal use exactly the same face, including
    /// on compact snapshots where the original PNG is intentionally omitted.
    @MainActor var dashboardImage: CGImage? {
        if let data = portrait, let source = CGImageSourceCreateWithData(data as CFData, nil),
           let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceThumbnailMaxPixelSize: DotAppearanceRules.portraitSize
           ] as CFDictionary) { return image }
        guard let glyph else { return nil }
        return dashboardPortrait(glyph)
    }
}

struct DotCharacterImage: View {
    let appearance: DotAppearance?
    // The receipt may replace a compact glyph with a PNG under the same ID.
    // Cache only this view's current appearance and decode on the first frame,
    // including still previews where an asynchronous view task may never run.
    @MainActor private final class Portrait {
        private var source: DotAppearance?
        private var image: CGImage?

        func resolve(_ appearance: DotAppearance?) -> CGImage? {
            if source != appearance {
                source = appearance
                image = appearance?.dashboardImage
            }
            return image
        }
    }
    @State private var portrait = Portrait()
    private static let defaultImage: CGImage? = {
        guard let data = Data(base64Encoded: DotAppearanceRules.defaultPngBase64),
              let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }()

    var body: some View {
        if let face = portrait.resolve(appearance) ?? Self.defaultImage {
            Image(decorative: face, scale: 1).resizable().scaledToFit()
        }
    }
}
