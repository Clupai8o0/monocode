import MonoCore
import SwiftUI

// Resolve sizes once per content-size category, including the two fractional
// sizes that SwiftUI's relative system fonts don't support until iOS 26.
nonisolated struct RowFonts: Equatable, Sendable {
    let body: CGFloat
    let headings: [CGFloat]

    @MainActor init(category: UIContentSizeCategory)
    {
        let traits = UITraitCollection(preferredContentSizeCategory: category)
        body = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits).pointSize
        headings = [
            UIFont.preferredFont(forTextStyle: .title3, compatibleWith: traits).pointSize,
            UIFontMetrics(forTextStyle: .title3).scaledValue(for: 18, compatibleWith: traits),
            UIFont.preferredFont(forTextStyle: .callout, compatibleWith: traits).pointSize
        ]
    }
}

nonisolated struct MarkdownPiece: Equatable, Sendable {
    enum Kind: Equatable {
        case paragraph
        case heading(Int)
        case list(marker: String, depth: Int)
        case task(depth: Int, checked: Bool, pick: String, key: String)
        case quote
        case code(language: String?)
        case cursor
    }

    let kind: Kind
    var text: AttributedString
    let label: String
    var taskStreaming = false
    var separateCursor = false
    var code: [String] = []

    static func parse(_ source: String, fonts: RowFonts, blockID: String = "") -> [Self]
    {
        MarkdownKt.parseMarkdown(text: source).enumerated().map { index, block in
            switch onEnum(of: block) {
            case .paragraph(let p):
                formatted(.paragraph, p.spans, fonts)
            case .heading(let h):
                formatted(.heading(Int(h.level)), h.spans, fonts)
            case .bullet(let b):
                formatted(.list(marker: "•", depth: Int(b.depth)), b.spans, fonts)
            case .numbered(let n):
                formatted(.list(marker: "\(n.n).", depth: 0), n.spans, fonts)
            case .task(let t):
                formatted(.task(depth: Int(t.depth), checked: t.checked, pick: t.pick,
                                key: DraftPicksKt.pickKey(blockId: blockID, index: Int32(index), pick: t.pick)),
                          t.spans, fonts)
            case .quote(let q):
                formatted(.quote, q.spans, fonts)
            case .code(let c):
                Self(kind: .code(language: c.lang?.nonBlank), text: AttributedString(c.text), label: c.text,
                     code: codeChunks(c.text))
            }
        }
    }

    // One Text for a long block is measured and drawn again for every streamed line.
    static func codeChunks(_ text: String, size: Int = 40) -> [String]
    {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        return stride(from: 0, to: lines.count, by: size).map { start in
            lines[start..<min(start + size, lines.count)].joined(separator: "\n")
        }
    }

    mutating func addCursor()
    {
        if case .code = kind {
            separateCursor = true
        } else if label.isEmpty {
            separateCursor = true
        } else {
            var cursor = AttributedString(" ▍")
            cursor.foregroundColor = Mono.textFaint
            text += cursor
        }
    }

    private static func formatted(_ kind: Kind, _ spans: [any MdSpan], _ fonts: RowFonts) -> Self
    {
        var size = fonts.body
        var weight: Font.Weight = .regular
        if case .heading(let level) = kind {
            weight = .semibold
            if fonts.headings.indices.contains(level - 1) {
                size = fonts.headings[level - 1]
            }
        }
        let font = Font.system(size: size, weight: weight)
        var text = AttributedString()
        for span in spans {
            var part: AttributedString
            switch onEnum(of: span) {
            case .plain(let p):
                part = AttributedString(p.text)
                part.font = font
            case .bold(let b):
                part = AttributedString(b.text)
                part.font = font.weight(.semibold)
            case .italic(let i):
                part = AttributedString(i.text)
                part.font = font.italic()
            case .code(let c):
                part = AttributedString(" \(c.text) ")
                part.font = .system(size: size * 0.9, design: .monospaced)
                part.backgroundColor = Mono.surfaceRaised
                part.foregroundColor = Mono.text
            case .link(let l):
                part = AttributedString(l.label)
                part.font = font
                part.link = URL(string: l.url)
                part.foregroundColor = Mono.link
                part.underlineStyle = .single
            }
            text += part
        }
        return Self(kind: kind, text: text, label: String(text.characters))
    }
}

struct MarkdownText: View {
    let piece: MarkdownPiece
    let pick: (String, String, Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            switch piece.kind {
            case .paragraph:
                content
            case .heading:
                content.accessibilityAddTraits(.isHeader)
            case .list(let marker, let depth):
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: marker).foregroundStyle(Mono.textMuted)
                    content
                }
                .padding(.leading, CGFloat(depth) * 14)
            case .task(let depth, let checked, let choice, let key):
                TaskBox(piece: piece, depth: depth, checked: checked, key: key) { ticked in
                    pick(key, choice, ticked)
                }
            case .quote:
                content
                    .foregroundStyle(Mono.textMuted)
                    .padding(.leading, 12)
                    .overlay(alignment: .leading) {
                        Mono.textFaint.frame(width: 2).accessibilityHidden(true)
                    }
            case .code(let language):
                VStack(alignment: .leading, spacing: 6) {
                    if let language {
                        Text(verbatim: language).font(.caption2.monospaced()).foregroundStyle(Mono.textFaint)
                    }
                    ScrollView(.horizontal) {
                        VStack(alignment: .leading, spacing: 2) {
                            ForEach(piece.code.indices, id: \.self) { index in
                                Text(verbatim: piece.code[index]).fixedSize()
                            }
                        }
                        .font(.footnote.monospaced())
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(12)
                .background(Mono.surface, in: .mono(Mono.radiusRow))
                .overlay { RoundedRectangle(cornerRadius: Mono.radiusRow).strokeBorder(Mono.stroke) }
            case .cursor:
                EmptyView()
            }
            if piece.separateCursor {
                Text("▍").foregroundStyle(Mono.textFaint).accessibilityHidden(true)
            }
        }
        .font(.body)
        .lineSpacing(3)
        .tint(Mono.link)
    }

    private var content: some View {
        Text(piece.text)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel(Text(verbatim: piece.label))
    }
}

private struct TaskBox: View {
    @EnvironmentObject private var status: PickStatus
    @Environment(\.openURL) private var openURL
    let piece: MarkdownPiece
    let depth: Int
    let checked: Bool
    let key: String
    let pick: (Bool) -> Void

    private var ticked: Bool { status.ticked[key]?.boolValue ?? checked }

    private func toggle()
    {
        if !piece.taskStreaming { pick(!ticked) }
    }

    var body: some View {
        HStack(spacing: 8) {
            ZStack {
                let mark = RoundedRectangle.mono(5)
                mark.fill(ticked ? Mono.accent : .clear)
                mark.strokeBorder(ticked ? Mono.accent : Mono.textMuted, lineWidth: 1.5)
                if ticked {
                    Image(systemName: "checkmark")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(Mono.onPrimary)
                }
            }
            .frame(width: 20, height: 20)
            Text(piece.text)
                .fixedSize(horizontal: false, vertical: true)
                .environment(\.isEnabled, true)
        }
        .padding(.leading, CGFloat(depth) * 14)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
        .gesture(TapGesture().onEnded { toggle() }, isEnabled: !piece.taskStreaming)
        .accessibilityElement(children: .ignore)
        .accessibilityIdentifier("task-box")
        .accessibilityLabel(Text(verbatim: piece.label))
        .accessibilityValue(ticked ? "Ticked" : "Not ticked")
        .accessibilityAddTraits([.isButton, .isToggle])
        .accessibilityAction { toggle() }
        .disabled(piece.taskStreaming)
        // The row is one VoiceOver element, so expose each inline link as an action.
        .accessibilityActions {
            ForEach(Array(piece.text.runs.enumerated()), id: \.offset) { _, run in
                if let url = run.link {
                    let label = String(piece.text[run.range].characters)
                    Button("Open \(label)") { openURL(url) }
                }
            }
        }
    }
}
