import MonoCore
import SwiftUI

enum ComposerText {
    static func configure(_ field: UITextView)
    {
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.smartInsertDeleteType = .no
        field.autocorrectionType = .default
        field.autocapitalizationType = .none
        field.returnKeyType = .default
    }

    static func message(_ input: String) -> String
    {
        input.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func set(_ text: String, in field: UITextView)
    {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = 2
        let attributes: [NSAttributedString.Key: Any] = [
            .paragraphStyle: paragraph,
            .font: UIFont.preferredFont(forTextStyle: .subheadline, compatibleWith: field.traitCollection),
            .foregroundColor: UIColor(Mono.text)
        ]
        field.unmarkText()
        field.attributedText = NSAttributedString(string: text, attributes: attributes)
        field.typingAttributes = attributes
        field.accessibilityValue = text
    }

    static func restoring(_ refused: String, before draft: String) -> String
    {
        draft.nonBlank == nil ? refused : refused + "\n\n" + draft
    }
}

final class ComposerState: NSObject, ObservableObject, UITextViewDelegate {
    @Published private(set) var text: String
    @Published private(set) var working = false
    @Published private(set) var runID: String?
    @Published private(set) var meta: SessionMeta?
    @Published private(set) var modelName = ""
    weak var field: UITextView?
    private let model: any PhoneModel
    private let chat: ScreenChat
    private let feed: TranscriptFeed
    private var lastSerial: Int64?
    private var replacing = false

    init(model: any PhoneModel, chat: ScreenChat, feed: TranscriptFeed)
    {
        self.model = model
        self.chat = chat
        self.feed = feed
        text = model.draft(sessionId: chat.sessionId)
    }

    private var current: Bool { model.screen.value as? ScreenChat == chat }

    func update(session meta: SessionMeta?, modelName: String, working: Bool, runID: String?)
    {
        if self.meta?.id != meta?.id || self.meta?.modelSettings != meta?.modelSettings
            || self.meta?.runtimeMode != meta?.runtimeMode || self.meta?.model != meta?.model
            || self.meta?.harness != meta?.harness {
            self.meta = meta
        }
        if self.modelName != modelName { self.modelName = modelName }
        if self.working != working { self.working = working }
        if self.runID != runID { self.runID = runID }
    }

    func textViewDidChange(_ textView: UITextView)
    {
        guard !replacing, current else { return }
        text = textView.text
        textView.accessibilityValue = text
        model.saveDraft(sessionId: chat.sessionId, text: text)
    }

    private func replace(_ value: String)
    {
        replacing = true
        if let field {
            ComposerText.set(value, in: field)
        }
        text = value
        model.saveDraft(sessionId: chat.sessionId, text: value)
        replacing = false
    }

    func restore() async
    {
        for await waiting in model.unsent {
            guard !Task.isCancelled, current, let serial = waiting[chat.sessionId]?.serial,
                  serial != lastSerial, let refused = model.takeUnsent(sessionId: chat.sessionId) else {
                continue
            }
            lastSerial = serial
            replace(ComposerText.restoring(refused, before: field?.text ?? text))
        }
    }

    func send()
    {
        let message = ComposerText.message(field?.text ?? text)
        guard current, !message.isEmpty else { return }
        replace("")
        model.send(text: message)
        feed.followEnd()
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }

    func stop(_ run: String?)
    {
        guard current, let run else { return }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        model.stop(runId: run)
    }
}

struct Composer: View {
    @ObservedObject var state: ComposerState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let run = state.runID
        let ready = state.text.nonBlank != nil
        VStack(spacing: 0) {
            MessageField(delegate: state, text: state.text, identifier: "composer", label: "Message",
                         lines: 6, editable: true, bottomInset: 2) { state.field = $0 }
                .frame(maxWidth: .infinity)
                .overlay(alignment: .topLeading) {
                    if state.text.isEmpty { MessagePlaceholder(text: "Message") }
                }
            HStack(spacing: 0) {
                SessionMetaStrip(meta: state.meta, name: state.modelName)
                    .padding(.trailing, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if ready || !state.working {
                    action(send: true, ready: ready, perform: state.send)
                }
                if state.working {
                    action(send: false, ready: true) { state.stop(run) }
                }
            }
            .padding(.leading, 16)
            .padding(.trailing, 4)
        }
        .background(Mono.surface, in: .mono(Mono.radiusComposer))
        .overlay {
            RoundedRectangle.mono(Mono.radiusComposer).strokeBorder(Mono.stroke).allowsHitTesting(false)
        }
        .padding(8)
        .background(Mono.background)
        .task { await state.restore() }
    }

    private func action(send: Bool, ready: Bool, perform: @escaping () -> Void) -> some View
    {
        Button(action: perform) {
            SquareIcon(symbol: send ? "arrow.up" : "stop.fill", ready: ready)
        }
        .buttonStyle(ChatButtonStyle())
        .disabled(!ready)
        .accessibilityIdentifier(send ? "send" : "stop")
        .accessibilityLabel(send ? "↑" : "■")
        .accessibilityHint(send ? "Sends the message" : "Stops the agent")
        .accessibilityInputLabels([send ? "Send" : "Stop"])
        .transition((reduceMotion ? AnyTransition.opacity : .opacity.combined(with: .scale(scale: 0.9)))
            .animation(.easeOut(duration: 0.15)))
    }
}

/// What the session runs on. Drops details from the right when there is no room.
private struct SessionMetaStrip: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let meta: SessionMeta?
    let name: String

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                Text(verbatim: name)
            } else if let meta {
                ViewThatFits(in: .horizontal) {
                    strip(meta, effort: true, permission: true)
                    strip(meta, effort: true, permission: false)
                    strip(meta, effort: false, permission: false)
                    Text(verbatim: name)
                }
            }
        }
        .font(.caption)
        .foregroundStyle(Mono.textMuted)
        .lineLimit(1)
        .allowsHitTesting(false)
        .accessibilityElement(children: .combine)
    }

    private func strip(_ meta: SessionMeta, effort: Bool, permission: Bool) -> some View
    {
        HStack(spacing: 12) {
            HStack(spacing: 6) {
                HarnessIcon(harness: meta.harness, size: 14)
                Text(verbatim: name)
            }
            if effort, let value = ModelDisplayKt.sessionEffort(settings: meta.modelSettings) {
                HStack(spacing: 6) {
                    if let level = EffortLevel.bars(for: value) { EffortMeterView(level: level) }
                    Text(verbatim: EffortLevel.name(for: value))
                }
            }
            if permission, let label = NewSessionKt.RUNTIME_MODE_LABELS[meta.runtimeMode] {
                HStack(spacing: 4) {
                    PermissionIcon(mode: meta.runtimeMode)
                    Text(verbatim: label)
                }
            }
        }
        .fixedSize()
    }
}

struct MessagePlaceholder: View {
    let text: String

    var body: some View {
        Text(verbatim: text)
            .font(.subheadline)
            .foregroundStyle(Mono.textFaint)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .accessibilityHidden(true)
            .allowsHitTesting(false)
    }
}

struct MessageField: UIViewRepresentable {
    let delegate: any UITextViewDelegate
    let text: String
    let identifier: String
    let label: String
    let lines: Int
    let editable: Bool
    var bottomInset: CGFloat = 12
    let attach: (UITextView) -> Void

    func makeUIView(context: Context) -> UITextView
    {
        let field = UITextView()
        ComposerText.configure(field)
        field.backgroundColor = .clear
        field.textColor = UIColor(Mono.text)
        field.tintColor = UIColor(Mono.accent)
        field.font = .preferredFont(forTextStyle: .subheadline)
        field.adjustsFontForContentSizeCategory = true
        field.textContainerInset = UIEdgeInsets(top: 12, left: 16, bottom: bottomInset, right: 16)
        field.textContainer.lineFragmentPadding = 0
        field.scrollsToTop = false
        field.accessibilityIdentifier = identifier
        field.accessibilityLabel = label
        ComposerText.set(text, in: field)
        field.delegate = delegate
        attach(field)
        return field
    }

    func updateUIView(_ field: UITextView, context: Context)
    {
        // The delegate owns edits. Reassigning text here interrupts marked input.
        if field.isEditable != editable { field.isEditable = editable }
        field.invalidateIntrinsicContentSize()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView field: UITextView, context: Context) -> CGSize?
    {
        guard let width = proposal.width, width.isFinite, width > 0 else { return nil }
        let font = field.font ?? UIFont.preferredFont(forTextStyle: .subheadline, compatibleWith: field.traitCollection)
        let measured = field.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let maximum = ceil(CGFloat(lines) * font.lineHeight) + CGFloat(lines - 1) * 2 + 12 + bottomInset
        return CGSize(width: width, height: max(36 + bottomInset, min(measured.height, maximum)))
    }
}
