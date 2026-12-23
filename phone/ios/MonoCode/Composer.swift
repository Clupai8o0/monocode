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

    func update(working: Bool, runID: String?)
    {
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
        let send = state.text.nonBlank != nil
        let run = state.runID
        HStack(alignment: .bottom, spacing: 8) {
            MessageField(delegate: state, text: state.text, identifier: "composer", label: "Message",
                         lines: 6, editable: true) { state.field = $0 }
                .frame(maxWidth: .infinity, minHeight: 48)
                .background(Mono.surface, in: .rect(cornerRadius: 22))
                .overlay(alignment: .topLeading) {
                    if state.text.isEmpty {
                        Text("Message")
                            .font(.subheadline)
                            .foregroundStyle(Mono.textFaint)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 12)
                            .accessibilityHidden(true)
                            .allowsHitTesting(false)
                    }
                }
            if send {
                action(send: true, perform: state.send)
            }
            if state.working {
                action(send: false) { state.stop(run) }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Mono.background)
        .task { await state.restore() }
    }

    private func action(send: Bool, perform: @escaping () -> Void) -> some View
    {
        Button(action: perform) {
            Image(systemName: send ? "arrow.up" : "stop.fill")
                .font(.headline)
                .frame(width: 48, height: 48)
                .foregroundStyle(send ? Mono.background : Mono.text)
                .background(send ? Mono.accent : Mono.surfaceRaised, in: Circle())
                .contentShape(Rectangle())
        }
        .buttonStyle(ChatButtonStyle())
        .accessibilityIdentifier(send ? "send" : "stop")
        .accessibilityLabel(send ? "↑" : "■")
        .accessibilityHint(send ? "Sends the message" : "Stops the agent")
        .accessibilityInputLabels([send ? "Send" : "Stop"])
        .transition((reduceMotion ? AnyTransition.opacity : .opacity.combined(with: .scale(scale: 0.9)))
            .animation(.easeOut(duration: 0.15)))
    }
}

struct MessageField: UIViewRepresentable {
    let delegate: any UITextViewDelegate
    let text: String
    let identifier: String
    let label: String
    let lines: Int
    let editable: Bool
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
        field.textContainerInset = UIEdgeInsets(top: 12, left: 16, bottom: 12, right: 16)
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
        let maximum = ceil(CGFloat(lines) * font.lineHeight) + CGFloat(lines - 1) * 2 + 24
        return CGSize(width: width, height: max(48, min(measured.height, maximum)))
    }
}
