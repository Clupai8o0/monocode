import SwiftUI

struct TranscriptRow: View {
    let row: ChatRow
    let expanded: Bool
    let beginFold: (Bool) -> () -> Void
    let decide: (ApprovalRow, Bool) -> Void
    let pick: (String, String, Bool) -> Void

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
                        .font(.body).lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 11)
                        .background(Mono.surfaceRaised, in: UnevenRoundedRectangle(
                            topLeadingRadius: 22, bottomLeadingRadius: 22, bottomTrailingRadius: 7,
                            topTrailingRadius: 22, style: .continuous))
                    if draft {
                        Text("Draft").font(.caption2).foregroundStyle(Mono.textFaint).padding(.trailing, 6)
                    }
                }
            }
        case .markdown(let piece):
            MarkdownText(piece: piece, pick: pick)
        case .reasoning(let text):
            FoldRow(open: expanded, beginFold: beginFold) {
                HStack(spacing: 8) {
                    RowSymbol(name: "brain")
                    Text("Thinking")
                }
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
                    .background(Mono.fill, in: .mono(Mono.radiusRow))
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

private extension ToolRow {
    var symbol: String {
        switch kind?.lowercased() {
        case "execute", "bash", "shell", "command", "terminal": "terminal"
        case "read", "edit", "write", "delete", "move", "patch", "file": "doc.text"
        case "search", "grep", "glob": "magnifyingglass"
        case "fetch", "web", "browser": "globe"
        case "think", "thinking": "brain"
        default: "wrench"
        }
    }
}

private struct RowSymbol: View {
    let name: String

    var body: some View {
        SymbolPicture(name: name, style: .footnote)
            .foregroundStyle(Mono.textMuted)
            .frame(minWidth: 18)
            .accessibilityHidden(true)
    }
}

private struct ToolTitle: View {
    let tool: ToolRow

    var body: some View {
        HStack(spacing: 8) {
            RowSymbol(name: tool.symbol)
            Text(verbatim: tool.title)
                .font(.subheadline)
                .foregroundStyle(Mono.textMuted)
                .lineLimit(1)
            if tool.status != .completed {
                Circle()
                    .fill(tool.status == .failed ? Mono.error : Mono.accent)
                    .frame(width: 7, height: 7)
                    .accessibilityHidden(true)
            }
            if !tool.suffix.isEmpty {
                Text(verbatim: tool.suffix)
                    .font(.caption)
                    .foregroundStyle(Mono.textFaint)
                    .lineLimit(1)
                    .layoutPriority(1)
            }
            Spacer(minLength: 0)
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
                HStack(spacing: 8) {
                    label()
                    Spacer(minLength: 0)
                    SymbolPicture(name: "chevron.right", style: .caption1, weight: .semibold)
                        .foregroundStyle(Mono.textFaint)
                        .rotationEffect(.degrees(open ? 90 : 0))
                        .accessibilityHidden(true)
                }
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
