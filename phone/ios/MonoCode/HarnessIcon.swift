import SwiftUI

/// The agent's mark, as on the Mac. Marks without their own colours take the text colour.
struct HarnessIcon: View {
    private static let colored: Set<String> = ["claude", "codex", "antigravity", "omp"]
    private static let plain: Set<String> = ["cursor", "grok", "opencode", "pi", "fx", "hermes", "devin"]

    @ScaledMetric private var side: CGFloat
    let harness: String

    init(harness: String, size: CGFloat)
    {
        self.harness = harness
        _side = ScaledMetric(wrappedValue: size, relativeTo: .caption)
    }

    var body: some View {
        mark
            .scaledToFit()
            .foregroundStyle(Mono.text)
            .frame(width: side, height: side)
            .accessibilityHidden(true)
    }

    private var mark: Image {
        if Self.colored.contains(harness) {
            Image("harness-\(harness)").renderingMode(.original).resizable()
        } else if Self.plain.contains(harness) {
            Image("harness-\(harness)").renderingMode(.template).resizable()
        } else {
            Image(systemName: "terminal").resizable()
        }
    }
}

struct PermissionIcon: View {
    let mode: String

    var body: some View {
        let full = mode == "full-access"
        Image(systemName: full ? "exclamationmark.shield" : "checkmark.shield")
            .foregroundStyle(full ? Mono.needsYou : Mono.textMuted)
            .accessibilityHidden(true)
    }
}
