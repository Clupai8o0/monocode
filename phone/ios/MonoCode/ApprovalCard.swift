import MonoCore
import SwiftUI

final class ReplyStatus: ObservableObject {
    @Published var pending: Set<ReplyKey> = []
    /// Its machine can't be reached, so no answer would arrive.
    @Published var away = false
}

final class PickStatus: ObservableObject {
    @Published var ticked: [String: KotlinBoolean] = [:]
}

/// A card can turn into another request, or slide under the finger, in the moment before a tap. Answers given that soon
/// after a change were meant for what was there before, so they don't count.
final class AnswerGuard {
    private var since = Date.distantPast

    var settled: Bool { Date.now.timeIntervalSince(since) > 0.5 }

    func moved()
    {
        since = .now
    }
}

struct ReplyButtons: ViewModifier {
    @EnvironmentObject private var status: ReplyStatus
    let run: String?
    let request: Int32
    let question: Bool

    func body(content: Content) -> some View
    {
        let busy = run.map { status.pending.contains(ReplyKey(runId: $0, requestId: request, question: question)) } ?? false
        let off = busy || status.away
        content.disabled(off).opacity(off ? 0.45 : 1)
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

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.circle")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Mono.needsYou)
                    .accessibilityHidden(true)
                Text("Allow this?")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Mono.needsYou)
            }
            Text(verbatim: row.title)
                .font(.footnote.monospaced())
                .fixedSize(horizontal: false, vertical: true)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Mono.background, in: .mono(Mono.radiusRow))
            if let detail = row.detail {
                Text(verbatim: detail)
                    .font(.caption.monospaced())
                    .foregroundStyle(Mono.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ChoiceLayout(spacing: 8) {
                CardButton(title: "Deny") { decide(false) }
                CardButton(title: "Allow", main: true) { decide(true) }
            }
            .modifier(ReplyButtons(run: row.runID, request: row.requestID, question: false))
        }
        .padding(14)
        .background(Mono.surface, in: .mono(Mono.radiusCard))
    }
}
