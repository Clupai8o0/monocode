import SwiftUI

enum EffortLevel {
    static func bars(for value: String?) -> Int?
    {
        guard let value else { return nil }
        let steps = ["low", "medium", "high", "xhigh", "max"]
        guard let index = steps.firstIndex(of: value.lowercased()) else { return nil }
        return index + 1
    }

    static func name(for value: String) -> String
    {
        value.lowercased() == "xhigh" ? "Extra high" : value.prefix(1).uppercased() + value.dropFirst()
    }

    static func color(level: Int) -> Color
    {
        switch level {
        case 1: return Mono.textMuted
        case 2: return Color(red: 0.22, green: 0.74, blue: 0.97)
        case 3: return Color(red: 0.20, green: 0.78, blue: 0.60)
        case 4: return Color(red: 0.98, green: 0.57, blue: 0.24)
        default: return Mono.needsYou
        }
    }
}

struct EffortMeterView: View {
    let level: Int
    var height: CGFloat = 12

    private let heights: [CGFloat] = [0.40, 0.55, 0.70, 0.85, 1.0]

    var body: some View {
        HStack(alignment: .bottom, spacing: 2) {
            ForEach(0..<5, id: \.self) { index in
                RoundedRectangle(cornerRadius: 1, style: .continuous)
                    .fill(index < level ? EffortLevel.color(level: level) : Mono.fillStrong)
                    .frame(width: 3, height: max(2, height * heights[index]))
            }
        }
        .frame(height: height, alignment: .bottom)
        .accessibilityHidden(true)
    }
}
