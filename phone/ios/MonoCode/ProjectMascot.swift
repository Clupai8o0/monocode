import MonoCore
import SwiftUI

/// Owned by the app, observed only by the pictures. The single icons collector calls update in order.
@MainActor
final class ProjectImages: ObservableObject {
    @Published private(set) var images: [String: UIImage] = [:]
    private var tried: Set<String> = []

    func update(_ icons: [String: KotlinByteArray]) async
    {
        let hashes = Set(icons.keys)
        guard hashes != tried else { return }
        let incoming = icons.filter { !tried.contains($0.key) }.mapValues { CacheFilesKt.projectIconData(bytes: $0) }
        let decoded = await Task.detached(priority: .utility) {
            incoming.compactMapValues { data -> UIImage? in
                guard let image = UIImage(data: data) else { return nil }
                return image.preparingForDisplay() ?? image
            }
        }.value
        tried = hashes
        images = images.filter { hashes.contains($0.key) }.merging(decoded) { _, new in new }
    }
}

nonisolated struct ProjectMascot: Equatable {
    enum Choice: Equatable {
        case icon(UIImage)
        case sprite(bits: UInt64, rgb: UInt32)
    }

    let icon: String?
    let bits: UInt64
    let rgb: UInt32

    init(project: HostProject?)
    {
        self.init(cwd: project?.cwd ?? "", look: project?.look)
    }

    init(cwd: String, look: ProjectLook?)
    {
        let seed = Self.seed(from: cwd)
        icon = look?.icon
        bits = look?.sprite.flatMap { UInt64($0, radix: 16) }
            ?? MascotTable.sprites[Self.spriteIndex(project: seed)].bits
        rgb = look?.color.flatMap { UInt32($0.dropFirst(), radix: 16) }
            ?? UInt32(MascotTable.colors[Self.colorIndex(project: seed)])
    }

    func choice(in images: [String: UIImage]) -> Choice
    {
        if let icon, let image = images[icon] { return .icon(image) }
        return .sprite(bits: bits, rgb: rgb)
    }

    nonisolated static func seed(from cwd: String) -> String
    {
        cwd.lastPathComponent
    }

    nonisolated static func colorIndex(project: String) -> Int
    {
        var hash: UInt32 = 0
        for unit in project.utf16 {
            hash = (hash &* 31 &+ UInt32(unit)) & 0xFFFF_FFFF
        }
        let count = MascotTable.colors.count
        guard count > 1 else { return 0 }
        return Int((hash % UInt32(count - 1)) + 1)
    }

    nonisolated static func spriteIndex(project: String) -> Int
    {
        var hash: UInt32 = 0
        for unit in project.utf16 {
            hash = (hash &* 131 &+ UInt32(unit)) & 0xFFFF_FFFF
        }
        return Int(hash % UInt32(MascotTable.sprites.count))
    }

    nonisolated static func mascotName(project: String) -> String
    {
        MascotTable.sprites[spriteIndex(project: project)].name
    }
}

struct ProjectMascotView: View {
    @Environment(\.displayScale) private var displayScale
    @EnvironmentObject private var images: ProjectImages
    let picture: ProjectMascot
    var size: CGFloat = 40

    var body: some View {
        Group {
            switch picture.choice(in: images.images) {
            case .icon(let image):
                Image(uiImage: image)
                    .renderingMode(.original)
                    .resizable()
                    .scaledToFit()
                    .frame(width: size, height: size)
                    .clipShape(.mono(size * 0.29))
            case .sprite(let bits, let rgb):
                sprite(bits, tint: Color(rgb: rgb))
            }
        }
        .background(Mono.surface, in: .mono(size * 0.29))
        .accessibilityHidden(true)
    }

    private func sprite(_ bits: UInt64, tint: Color) -> some View
    {
        // Whole screen pixels per square, or thin seams show between them.
        let cell = max(1, (size * 0.55 / 8 * displayScale).rounded(.down)) / displayScale
        return Canvas { context, _ in
            for row in 0..<8 {
                for column in 0..<8 {
                    let shift = (7 - row) * 8 + (7 - column)
                    guard bits & (1 << shift) != 0 else { continue }
                    let rect = CGRect(x: CGFloat(column) * cell, y: CGFloat(row) * cell, width: cell, height: cell)
                    context.fill(Path(rect), with: .color(tint))
                }
            }
        }
        .frame(width: cell * 8, height: cell * 8)
        .frame(width: size, height: size)
        .background(tint.opacity(0.17), in: .mono(size * 0.29))
    }
}

private extension Color
{
    nonisolated init(rgb: UInt32)
    {
        self.init(
            red: Double((rgb >> 16) & 0xFF) / 255,
            green: Double((rgb >> 8) & 0xFF) / 255,
            blue: Double(rgb & 0xFF) / 255
        )
    }
}
