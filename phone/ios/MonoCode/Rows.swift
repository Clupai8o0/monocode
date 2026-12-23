import SwiftUI

struct TranscriptRow: View {
    let row: ChatRow
    let expanded: Bool
    let beginFold: (Bool) -> () -> Void
    let decide: (ApprovalRow, Bool) -> Void

    var body: some View {
        content
            .foregroundStyle(Mono.text)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.top, row.spacing)
    }

    @ViewBuilder private var content: some View {
        switch row.content {
        case .user(let text, let draft):
            BubbleLayout {
                VStack(alignment: .trailing, spacing: 4) {
                    Text(verbatim: text)
                        .font(.subheadline).lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(Mono.surfaceRaised, in: .rect(cornerRadius: 18))
                    if draft {
                        Text("Draft").font(.caption2).foregroundStyle(Mono.textFaint).padding(.trailing, 6)
                    }
                }
            }
        case .markdown(let piece):
            MarkdownText(piece: piece)
        case .reasoning(let text):
            FoldRow(open: expanded, beginFold: beginFold) {
                Text("Thinking")
            } detail: {
                if let text {
                    Text(verbatim: text).lineSpacing(2)
                }
            }
        case .approval(let approval):
            ApprovalCard(row: approval) { decide(approval, $0) }
        case .tool(let tool):
            if let detail = tool.detail {
                FoldRow(open: expanded, beginFold: beginFold) {
                    ToolTitle(tool: tool)
                } detail: {
                    ScrollView(.horizontal) {
                        Text(verbatim: detail)
                            .font(.caption.monospaced())
                            .lineLimit(30)
                            .fixedSize()
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(Mono.surface, in: .rect(cornerRadius: 10))
                }
            } else {
                ToolTitle(tool: tool).padding(.vertical, 4)
            }
        case .system(let text, let error):
            Text(verbatim: text)
                .font(.caption)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .foregroundStyle(error ? Mono.error : Mono.textMuted)
        case .muted(let text):
            Text(verbatim: text).font(.caption).foregroundStyle(Mono.textMuted)
        }
    }
}

private struct ToolTitle: View {
    let tool: ToolRow

    var body: some View {
        let color: Color = switch tool.status {
        case .completed: Mono.success
        case .failed: Mono.error
        case .running: Mono.accent
        }
        HStack(spacing: 8) {
            Circle().fill(color).frame(width: 7, height: 7).accessibilityHidden(true)
            Text(verbatim: tool.title)
                .font(.caption.monospaced())
                .foregroundStyle(Mono.textMuted)
                .lineLimit(1)
            if !tool.suffix.isEmpty {
                Text(verbatim: tool.suffix)
                    .font(.caption)
                    .foregroundStyle(Mono.textFaint)
                    .lineLimit(1)
                    .layoutPriority(1)
                    .padding(.leading, -8)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: tool.spoken))
    }
}

private struct FoldRow<Label: View, Detail: View>: View {
    @LocalState var open: Bool
    let beginFold: (Bool) -> () -> Void
    @ViewBuilder let label: () -> Label
    @ViewBuilder let detail: () -> Detail
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                let finish = beginFold(!open)
                withAnimation(.easeOut(duration: 0.15), completionCriteria: .removed) {
                    open.toggle()
                } completion: {
                    finish()
                }
            } label: {
                label()
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(open ? "Expanded" : "Collapsed")
            if open {
                detail()
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: -4)))
            }
        }
        .font(.caption)
        .foregroundStyle(Mono.textMuted)
    }
}

private struct BubbleLayout: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize
    {
        let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? subviews[0].sizeThatFits(.unspecified).width
        let size = subviews[0].sizeThatFits(ProposedViewSize(width: width * 0.85, height: nil))
        return CGSize(width: width, height: size.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ())
    {
        subviews[0].place(at: CGPoint(x: bounds.maxX, y: bounds.minY), anchor: .topTrailing,
                          proposal: ProposedViewSize(width: bounds.width * 0.85, height: nil))
    }
}
