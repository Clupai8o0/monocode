import MonoCore
import SwiftUI

struct RecallAnswer {
    let lines: [String]

    init(kind: String, answer: String)
    {
        guard kind == "watch" else {
            lines = [answer]
            return
        }
        var trimmed = answer[...]
        while let end = trimmed.last, end == "\r" || end == "\n" || end == "\r\n" {
            trimmed.removeLast()
        }
        lines = trimmed.split(omittingEmptySubsequences: false) {
            $0 == "\n" || $0 == "\r" || $0 == "\r\n"
        }.map(String.init)
    }

    func visible(_ shown: Int) -> String
    {
        lines.prefix(shown).joined(separator: "\n")
    }
}

struct RecallCard: View {
    @EnvironmentObject private var app: AppState
    let item: ReviewItem
    @LocalState private var shown = 0
    @LocalState private var answer: RecallAnswer

    init(item: ReviewItem)
    {
        self.item = item
        _answer = LocalState(initialValue: RecallAnswer(kind: item.card.kind, answer: item.card.answer))
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { reader in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        prompt
                        if shown > 0 {
                            revealed
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 24)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("recall-card")
                }
                .scrollBounceBehavior(.always)
                .onChange(of: shown) { _, _ in
                    reader.scrollTo("latest", anchor: .bottom)
                }
            }
            HStack(spacing: 12) {
                if shown < answer.lines.count {
                    Button(shown == 0 ? "Show answer" : "Next") {
                        shown += 1
                    }
                    .buttonStyle(RecallButton())
                    .accessibilityIdentifier(shown == 0 ? "recall-show" : "recall-next")
                } else {
                    Button("Missed") { mark(.missed) }
                        .buttonStyle(RecallButton(secondary: true))
                        .accessibilityIdentifier("recall-missed")
                        .disabled(app.pairingBusy)
                    Button("Had it") { mark(.had) }
                        .buttonStyle(RecallButton())
                        .accessibilityIdentifier("recall-had")
                        .disabled(app.pairingBusy)
                }
            }
            .padding(.vertical, 16)
        }
        .padding(.horizontal, 20)
    }

    private func mark(_ result: CardResult)
    {
        guard !app.model.pairingBusy.value.boolValue, app.model.recall.value.queue?.items.first == item else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        app.model.answerRecall(item: item, result: result)
    }

    @ViewBuilder private var prompt: some View {
        HStack(spacing: 12) {
            Text(verbatim: RecallText.kind(item.card.kind))
                .font(.caption.weight(.medium))
                .foregroundStyle(Mono.accent)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(Mono.accent.opacity(0.10), in: .rect(cornerRadius: 8))
                .layoutPriority(1)
            Text(verbatim: item.stepTitle)
                .font(.caption)
                .foregroundStyle(Mono.textMuted)
                .lineLimit(1)
        }
        if let title = item.exerciseTitle {
            Text(verbatim: "From your laptop · \(title)")
                .font(.caption)
                .foregroundStyle(Mono.needsYou)
                .padding(.top, 12)
                .accessibilityIdentifier("recall-exercise")
        }
        Text(verbatim: item.card.prompt)
            .font(.largeTitle.weight(.semibold))
            .padding(.top, 20)
            .accessibilityIdentifier("recall-prompt")
        if let example = item.card.example?.nonBlank {
            Text(verbatim: example)
                .font(.subheadline.monospaced())
                .lineSpacing(2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
                .background(Mono.surface, in: .rect(cornerRadius: 12))
                .padding(.top, 16)
        }
    }

    @ViewBuilder private var revealed: some View {
        Text("Answer")
            .font(.subheadline.weight(.medium))
            .foregroundStyle(Mono.accent)
            .padding(.top, 32)
        Text(verbatim: answer.visible(shown))
            .font(.title2)
            .padding(.top, 8)
            .accessibilityIdentifier("recall-answer")
            .id("latest")
        if shown >= answer.lines.count {
            if let why = item.card.why?.nonBlank {
                Text(verbatim: why)
                    .font(.subheadline)
                    .lineSpacing(2)
                    .foregroundStyle(Mono.textMuted)
                    .padding(.top, 12)
                    .accessibilityIdentifier("recall-why")
            }
            if !item.links.isEmpty {
                Text("Links for this step")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Mono.textMuted)
                    .padding(.top, 20)
                    .accessibilityIdentifier("recall-links")
                RecallLinks(links: item.links)
            }
        }
    }
}

private struct RecallButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var secondary = false

    func makeBody(configuration: Configuration) -> some View
    {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 56)
            .foregroundStyle(!enabled ? Mono.textFaint : secondary ? Mono.text : Mono.background)
            .background(!enabled || secondary ? Mono.surfaceRaised : Mono.accent, in: .rect(cornerRadius: 14))
            .contentShape(Rectangle())
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1)
            .opacity(configuration.isPressed && reduceMotion ? 0.75 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
