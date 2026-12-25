import SwiftUI

enum ProjectMascot {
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

    nonisolated static func color(project: String) -> Color
    {
        Color(rgb: UInt32(MascotTable.colors[colorIndex(project: project)]))
    }
}

struct ProjectMascotView: View {
    @Environment(\.displayScale) private var displayScale
    let cwd: String
    var size: CGFloat = 40

    private var seed: String { ProjectMascot.seed(from: cwd) }
    private var bits: UInt64 { MascotTable.sprites[ProjectMascot.spriteIndex(project: seed)].bits }

    var body: some View {
        let tint = ProjectMascot.color(project: seed)
        // Whole screen pixels per square, or thin seams show between them.
        let cell = max(1, (size * 0.55 / 8 * displayScale).rounded(.down)) / displayScale
        Canvas { context, _ in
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
        .background(Mono.surface, in: .mono(size * 0.29))
        .accessibilityHidden(true)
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
