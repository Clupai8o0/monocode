import SwiftUI

// SwiftUI lays out a symbol again for every row that scrolls in. A picture drawn once per text size is cheaper.
struct SymbolPicture: View {
    let name: String
    let style: UIFont.TextStyle
    var weight = UIImage.SymbolWeight.regular
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.legibilityWeight) private var legibility

    var body: some View {
        Image(uiImage: SymbolPictures.image(Key(name: name, style: style, weight: weight, size: size,
                                                bold: legibility == .bold)))
            .renderingMode(.template)
    }

    struct Key: Hashable {
        let name: String
        let style: UIFont.TextStyle
        let weight: UIImage.SymbolWeight
        let size: DynamicTypeSize
        let bold: Bool
    }
}

@MainActor enum SymbolPictures {
    private static var drawn: [SymbolPicture.Key: UIImage] = [:]

    static func image(_ key: SymbolPicture.Key) -> UIImage
    {
        if let image = drawn[key] { return image }
        let traits = UITraitCollection {
            $0.preferredContentSizeCategory = UIContentSizeCategory(key.size)
            $0.legibilityWeight = key.bold ? .bold : .regular
        }
        let points = UIFont.preferredFont(forTextStyle: key.style, compatibleWith: traits).pointSize
        let weight: UIImage.SymbolWeight = !key.bold ? key.weight : key.weight == .regular ? .semibold : .heavy
        let setup = UIImage.SymbolConfiguration(pointSize: points, weight: weight)
        guard let symbol = UIImage(systemName: key.name, withConfiguration: setup) else { return UIImage() }
        let image = UIGraphicsImageRenderer(size: symbol.size).image { _ in
            symbol.withTintColor(.white, renderingMode: .alwaysOriginal).draw(at: .zero)
        }
        drawn[key] = image
        return image
    }
}
