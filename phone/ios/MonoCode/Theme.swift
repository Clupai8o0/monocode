import SwiftUI

nonisolated enum Mono {
    static let background = color(0x171717)
    static let surface = color(0x1F1F1F)
    static let surfaceRaised = color(0x262626)
    static let text = color(0xEBEBEB)
    static let textMuted = color(0x9A9A9A)
    static let textFaint = Color(uiColor: UIColor { traits in
        let level: CGFloat = traits.accessibilityContrast == .high ? 0x9A : 0x6B
        return UIColor(white: level / 255, alpha: 1)
    })
    static let onPrimary = Color.black
    static let primary = Color.white
    static let accent = color(0x4AA3F7)
    static let link = color(0x7DD3FC)
    static let needsYou = color(0xF5B942)
    static let error = color(0xF87171)
    static let success = color(0x6EE7B7)

    static var fill: Color { text.opacity(0.08) }
    static var fillStrong: Color { text.opacity(0.12) }
    static var stroke: Color { text.opacity(0.09) }
    static var strokeStrong: Color { text.opacity(0.35) }

    static let radiusIcon: CGFloat = 6
    static let radiusChip: CGFloat = 8
    static let radiusRow: CGFloat = 10
    static let radiusField: CGFloat = 12
    static let radiusCard: CGFloat = 14
    static let radiusComposer: CGFloat = 18

    private static func color(_ hex: Int) -> Color
    {
        Color(
            red: Double(hex >> 16) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }

    @MainActor static func configureBars()
    {
        let appearance = UINavigationBarAppearance()
        appearance.configureWithOpaqueBackground()
        appearance.backgroundColor = UIColor(background)
        appearance.shadowColor = nil
        appearance.titleTextAttributes = [.foregroundColor: UIColor(text)]
        let bar = UINavigationBar.appearance()
        bar.standardAppearance = appearance
        bar.scrollEdgeAppearance = appearance
        bar.compactAppearance = appearance
        bar.compactScrollEdgeAppearance = appearance
    }
}

extension Shape where Self == RoundedRectangle
{
    static func mono(_ radius: CGFloat) -> RoundedRectangle
    {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
    }
}

extension String {
    nonisolated var nonBlank: String? {
        trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : self
    }

    nonisolated var lastPathComponent: String
    {
        let trimmed = trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.split(separator: "/").last.map(String.init) ?? trimmed
    }
}

struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View
    {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: 50)
            .foregroundStyle(enabled ? Mono.onPrimary : Mono.textMuted)
            .background(enabled ? Mono.primary : Mono.fillStrong, in: .mono(Mono.radiusField))
            .contentShape(Rectangle())
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1)
            .opacity(configuration.isPressed && reduceMotion ? 0.75 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

struct SessionRowButtonStyle: ButtonStyle {
    let highlighted: Bool

    func makeBody(configuration: Configuration) -> some View
    {
        configuration.label
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .background {
                let fill = configuration.isPressed ? Mono.fillStrong : (highlighted ? Mono.fill : Color.clear)
                RoundedRectangle(cornerRadius: Mono.radiusRow, style: .continuous).fill(fill)
            }
    }
}

struct ListRowStyle: ButtonStyle {
    let minimumHeight: CGFloat

    func makeBody(configuration: Configuration) -> some View
    {
        configuration.label
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: minimumHeight, alignment: .leading)
            .contentShape(Rectangle())
            .background(configuration.isPressed ? Mono.fillStrong : .clear)
    }
}

struct RunningDot: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var size: CGFloat = 8

    var body: some View {
        let dot = Circle().fill(Mono.accent)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
        if reduceMotion {
            dot
        } else {
            dot.phaseAnimator([0.35, 1.0]) { content, opacity in
                content.opacity(opacity)
            } animation: { _ in
                .easeInOut(duration: 0.85)
            }
        }
    }
}

struct IconTile<Content: View>: View {
    let size: CGFloat
    @ViewBuilder var content: () -> Content

    var body: some View {
        content()
            .frame(width: size, height: size)
            .background(Mono.fill, in: .mono(Mono.radiusIcon))
    }
}

/// A 32 pt white square with a black symbol, in a 44 pt touch area.
struct SquareIcon: View {
    let symbol: String
    let ready: Bool

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(ready ? Mono.onPrimary : Mono.textMuted)
            .frame(width: 32, height: 32)
            .background(ready ? Mono.primary : Mono.fillStrong, in: .mono(9))
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }
}
