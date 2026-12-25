import SwiftUI

nonisolated enum Mono {
    static let background = color(0x101012)
    static let surface = color(0x1C1C1F)
    static let surfaceRaised = color(0x29292D)
    static let text = color(0xF2F2F4)
    static let textMuted = text.opacity(0.66)
    static let textFaint = Color(uiColor: UIColor { traits in
        UIColor(text).withAlphaComponent(traits.accessibilityContrast == .high ? 0.66 : 0.48)
    })
    static let onPrimary = background
    static let primary = text
    static let accent = color(0x5AAEF8)
    static let link = color(0x7DD3FC)
    static let needsYou = color(0xF8BD3E)
    static let error = color(0xFB7F8F)
    static let success = color(0x3ECF8E)

    /// What floats over a list.
    static let bar = color(0x2B2B2F).opacity(0.97)

    /// The picked one among others on `surfaceRaised`.
    static let selected = color(0x47474C)

    static var fill: Color { text.opacity(0.08) }
    static var fillStrong: Color { text.opacity(0.12) }
    static var stroke: Color { text.opacity(0.09) }
    static var strokeStrong: Color { text.opacity(0.35) }

    static let radiusChip: CGFloat = 8
    static let radiusRow: CGFloat = 12
    static let radiusField: CGFloat = 16
    static let radiusComposer: CGFloat = 23
    static let radiusCard: CGFloat = 24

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

/// One choice in a card. The main one is the one that lets the agent go on.
struct CardButton: View {
    let title: String
    var detail: String?
    var main = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(spacing: 2) {
                Text(verbatim: title).font(.headline)
                if let detail {
                    Text(verbatim: detail)
                        .font(.footnote)
                        .foregroundStyle(main ? Mono.onPrimary : Mono.textMuted)
                }
            }
            .multilineTextAlignment(.center)
            .foregroundStyle(main ? Mono.onPrimary : Mono.text)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(main ? Mono.primary : Mono.surfaceRaised, in: .mono(Mono.radiusField))
            .contentShape(Rectangle())
        }
        .buttonStyle(ChatButtonStyle())
    }
}

struct RoundIcon: View {
    let symbol: String
    var size: CGFloat = 46
    var main = false

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: size * 0.38, weight: .semibold))
            .foregroundStyle(main ? Mono.onPrimary : Mono.text)
            .frame(width: size, height: size)
            .background(main ? Mono.primary : Mono.surfaceRaised, in: Circle())
            .contentShape(Circle())
    }
}

/// A small turning ring. Core Animation turns it, so a list full of them costs the app nothing.
struct Spinner: UIViewRepresentable {
    var size: CGFloat = 13

    func makeUIView(context: Context) -> Ring
    {
        Ring(size: size)
    }

    func updateUIView(_ ring: Ring, context: Context)
    {
        ring.turn(every: context.environment.accessibilityReduceMotion ? 3 : 1)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: Ring, context: Context) -> CGSize?
    {
        CGSize(width: size, height: size)
    }

    final class Ring: UIView {
        private let arc = CAShapeLayer()
        private var seconds: Double?

        init(size: CGFloat)
        {
            super.init(frame: CGRect(x: 0, y: 0, width: size, height: size))
            isUserInteractionEnabled = false
            let line = size / 6
            let track = CAShapeLayer()
            for (layer, color) in [(track, Mono.fillStrong), (arc, Mono.accent)] {
                layer.frame = bounds
                layer.path = UIBezierPath(ovalIn: bounds.insetBy(dx: line / 2, dy: line / 2)).cgPath
                layer.fillColor = nil
                layer.strokeColor = UIColor(color).cgColor
                layer.lineWidth = line
                self.layer.addSublayer(layer)
            }
            arc.strokeEnd = 0.3
            arc.lineCap = .round
        }

        required init?(coder: NSCoder)
        {
            nil
        }

        func turn(every seconds: Double)
        {
            guard seconds != self.seconds else { return }
            self.seconds = seconds
            let turn = CABasicAnimation(keyPath: "transform.rotation.z")
            turn.toValue = Double.pi * 2
            turn.duration = seconds
            turn.repeatCount = .infinity
            // Else it stands still once the app was in the background.
            turn.isRemovedOnCompletion = false
            arc.add(turn, forKey: "turn")
        }
    }
}
