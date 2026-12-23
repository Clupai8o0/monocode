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
    static let accent = color(0x7DD3FC)
    static let needsYou = color(0xF5B942)
    static let error = color(0xF87171)
    static let success = color(0x6EE7B7)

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

extension String {
    nonisolated var nonBlank: String? {
        trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : self
    }
}

struct FilledButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View
    {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: 50)
            .foregroundStyle(enabled ? Mono.background : Mono.textFaint)
            .background(enabled ? Mono.accent : Mono.surfaceRaised, in: .rect(cornerRadius: 12))
            .contentShape(Rectangle())
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1)
            .opacity(configuration.isPressed && reduceMotion ? 0.75 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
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
            .background(configuration.isPressed ? Mono.surfaceRaised : .clear)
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
