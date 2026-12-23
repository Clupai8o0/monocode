import MonoCore
import SwiftUI

private struct RequestKey: Hashable {
    let runID: String?
    let requestID: Int32
}

final class QuestionState: ObservableObject {
    @Published private(set) var prompt: QuestionPrompt?
    private(set) var runID: String?

    func update(prompt: QuestionPrompt?, runID: String?)
    {
        guard self.prompt != prompt || (prompt != nil && self.runID != runID) else { return }
        self.runID = runID
        self.prompt = prompt
    }
}

struct QuestionSlot: View {
    @ObservedObject var state: QuestionState
    let available: CGFloat
    let model: any PhoneModel

    var body: some View {
        if let prompt = state.prompt {
            let key = RequestKey(runID: state.runID, requestID: prompt.requestId)
            QuestionCard(prompt: prompt, key: key, limit: min(340, max(0, available - 80)), model: model)
                .id(key)
                .padding(.horizontal, 12)
        }
    }
}

struct QuestionAnswers {
    var picks: [String: [String]] = [:]
    var typed: [String: String] = [:]

    mutating func pick(_ option: String, for id: String, multiple: Bool)
    {
        if !multiple {
            picks[id] = [option]
        } else if picks[id]?.contains(option) == true {
            picks[id]?.removeAll { $0 == option }
            if picks[id]?.isEmpty == true { picks[id] = nil }
        } else {
            picks[id, default: []].append(option)
        }
    }

    var custom: [String: String] {
        typed.compactMapValues { $0.trimmingCharacters(in: .whitespacesAndNewlines).nonBlank }
    }
}

private struct QuestionCard: View {
    let prompt: QuestionPrompt
    let key: RequestKey
    let limit: CGFloat
    let model: any PhoneModel
    @LocalState private var answers = QuestionAnswers()
    @LocalState private var height: CGFloat = 340

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let title = prompt.title?.nonBlank {
                    Text(verbatim: title).fontWeight(.medium)
                }
                ForEach(prompt.questions, id: \.id) { question in
                    questionBody(question)
                }
                actions
                    .modifier(ReplyButtons(run: key.runID, request: key.requestID, question: true))
            }
            .font(.subheadline)
            .lineSpacing(2)
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: min(limit, height))
        .background(Mono.surface)
        .clipShape(.rect(cornerRadius: 16))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("question-card")
    }

    private func questionBody(_ question: Question) -> some View
    {
        VStack(alignment: .leading, spacing: 6) {
            if let header = question.header?.nonBlank {
                Text(verbatim: header).font(.caption).foregroundStyle(Mono.textMuted)
            }
            Text(verbatim: question.prompt).fixedSize(horizontal: false, vertical: true)
            if !question.options.isEmpty {
                ChipLayout {
                    ForEach(question.options, id: \.id) { option in
                        let selected = answers.picks[question.id]?.contains(option.id) == true
                        Button {
                            answers.pick(option.id, for: question.id, multiple: question.multiSelect)
                            UISelectionFeedbackGenerator().selectionChanged()
                        } label: {
                            Text(verbatim: option.label)
                                .fontWeight(.medium)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 6)
                                .frame(minWidth: 44, minHeight: 44)
                                .foregroundStyle(selected ? Mono.background : Mono.text)
                                .background(selected ? Mono.accent : Mono.surfaceRaised, in: .rect(cornerRadius: 10))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(ChatButtonStyle())
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
            }
            if question.allowCustom {
                let custom = Binding(get: { answers.typed[question.id] ?? "" },
                                     set: { answers.typed[question.id] = $0 })
                OtherField(text: custom)
                    .padding(.horizontal, 12)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minHeight: 44)
                    .background(Mono.surfaceRaised, in: .rect(cornerRadius: 10))
            }
        }
    }

    private var actions: some View {
        HStack(spacing: 8) {
            Spacer(minLength: 0)
            Button {
                if let run = key.runID {
                    model.skipQuestion(runId: run, requestId: key.requestID)
                }
            } label: {
                Text("Skip").foregroundStyle(Mono.textMuted)
                    .frame(minWidth: 44, minHeight: 48)
                    .contentShape(Rectangle())
            }
            .accessibilityIdentifier("question-skip")
            Button {
                guard let run = key.runID else { return }
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                model.answer(runId: run, requestId: key.requestID, answers: answers.picks, custom: answers.custom)
            } label: {
                Text("Send").fontWeight(.semibold)
                    .padding(.horizontal, 16)
                    .frame(minWidth: 44, minHeight: 48)
                    .foregroundStyle(Mono.background)
                    .background(Mono.accent, in: .rect(cornerRadius: 10))
            }
            .buttonStyle(ChatButtonStyle())
            .accessibilityIdentifier("question-send")
        }
    }
}

struct OtherField: UIViewRepresentable {
    @Binding var text: String

    func makeUIView(context: Context) -> UITextField
    {
        makeField()
    }

    func makeField() -> UITextField
    {
        let field = UITextField()
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.smartInsertDeleteType = .no
        field.autocorrectionType = .default
        field.autocapitalizationType = .none
        field.returnKeyType = .default
        field.font = .preferredFont(forTextStyle: .subheadline)
        field.adjustsFontForContentSizeCategory = true
        field.textColor = UIColor(Mono.text)
        field.tintColor = UIColor(Mono.accent)
        field.attributedPlaceholder = NSAttributedString(string: "Other", attributes: [.foregroundColor: UIColor(Mono.textFaint)])
        field.accessibilityLabel = "Other"
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.text = text
        field.addAction(UIAction { [weak field] _ in
            text = field?.text ?? ""
        }, for: .editingChanged)
        field.addAction(UIAction { _ in }, for: .editingDidEndOnExit)
        return field
    }

    func updateUIView(_ field: UITextField, context: Context)
    {
        if field.markedTextRange == nil && field.text != text { field.text = text }
    }
}

private struct ChipLayout: Layout {
    private func arrange(_ subviews: Subviews, width: CGFloat, origin: CGPoint? = nil) -> CGSize
    {
        var x: CGFloat = 0
        var y: CGFloat = 0
        var bottom: CGFloat = 0
        var right: CGFloat = 0
        for chip in subviews {
            let size = chip.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0 && x + size.width > width {
                x = 0
                y = bottom + 4
            }
            if let origin {
                chip.place(at: CGPoint(x: origin.x + x, y: origin.y + y), proposal: ProposedViewSize(size))
            }
            right = max(right, x + size.width)
            bottom = max(bottom, y + size.height)
            x += size.width + 8
        }
        return CGSize(width: width.isFinite ? width : right, height: bottom)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ())
        -> CGSize
    {
        arrange(subviews, width: proposal.width ?? .infinity)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ())
    {
        _ = arrange(subviews, width: bounds.width, origin: bounds.origin)
    }
}
