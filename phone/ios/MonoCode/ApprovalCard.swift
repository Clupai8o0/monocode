import MonoCore
import SwiftUI

final class ReplyStatus: ObservableObject {
    @Published var pending: Set<ReplyKey> = []
}

struct ReplyButtons: ViewModifier {
    @EnvironmentObject private var status: ReplyStatus
    let run: String?
    let request: Int32
    let question: Bool

    func body(content: Content) -> some View
    {
        let busy = run.map { status.pending.contains(ReplyKey(runId: $0, requestId: request, question: question)) } ?? false
        content.disabled(busy).opacity(busy ? 0.45 : 1)
    }
}

struct ChatButtonStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View
    {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1)
            .opacity(configuration.isPressed && reduceMotion ? 0.75 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

struct ApprovalCard: View {
    let row: ApprovalRow
    let decide: (Bool) -> Void
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Allow this?")
                .font(.caption.weight(.medium))
                .foregroundStyle(Mono.needsYou)
            Text(verbatim: row.title)
                .font(.footnote.monospaced())
                .fixedSize(horizontal: false, vertical: true)
            if let detail = row.detail {
                Text(verbatim: detail)
                    .font(.caption.monospaced())
                    .foregroundStyle(Mono.textMuted)
                    .lineLimit(8)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if size.isAccessibilitySize {
                button(allow: true)
                button(allow: false)
            } else {
                HStack(spacing: 10) {
                    button(allow: false)
                    button(allow: true)
                }
            }
        }
        .padding(14)
        .background(Mono.surface, in: .rect(cornerRadius: 14))
    }

    private func button(allow: Bool) -> some View
    {
        Button {
            decide(allow)
        } label: {
            Text(allow ? "Allow" : "Deny")
                .font(.subheadline.weight(allow ? .semibold : .medium))
                .frame(maxWidth: .infinity, minHeight: 48)
                .foregroundStyle(allow ? Mono.background : Mono.text)
                .background(allow ? Mono.accent : .clear, in: .rect(cornerRadius: 10))
                .overlay {
                    if !allow {
                        RoundedRectangle(cornerRadius: 10).strokeBorder(Mono.textFaint, lineWidth: 1)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(ChatButtonStyle())
        .modifier(ReplyButtons(run: row.runID, request: row.requestID, question: false))
    }
}
