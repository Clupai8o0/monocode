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

    var isEmpty: Bool { picks.isEmpty && custom.isEmpty }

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
    @LocalState private var shown = AnswerGuard()
    @LocalState private var questionsHeight: CGFloat = 340
    @LocalState private var headerHeight: CGFloat = 48
    @LocalState private var actionsHeight: CGFloat = 68

    /// Skip and Send stay in view; only the questions between them scroll.
    var body: some View {
        VStack(spacing: 0) {
            header
                .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { headerHeight = $0 }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(prompt.questions, id: \.id) { question in
                        questionBody(question)
                    }
                }
                .padding(.horizontal, 14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { questionsHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: max(0, min(limit - headerHeight - actionsHeight, questionsHeight)))
            actions
                .modifier(ReplyButtons(run: key.runID, request: key.requestID, question: true))
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { actionsHeight = $0 }
        }
        .font(.subheadline)
        .lineSpacing(2)
        .background(Mono.surface, in: .mono(Mono.radiusCard))
        .overlay { RoundedRectangle(cornerRadius: Mono.radiusCard, style: .continuous).strokeBorder(Mono.stroke) }
        .onAppear(perform: shown.moved)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("question-card")
    }

    private var header: some View {
        HStack {
            if let title = headerTitle {
                Text(verbatim: title)
                    .font(.caption)
                    .foregroundStyle(Mono.textMuted)
            }
            Spacer(minLength: 0)
            Button {
                if let run = key.runID, shown.settled {
                    model.skipQuestion(runId: run, requestId: key.requestID)
                }
            } label: {
                Text("Skip").foregroundStyle(Mono.textMuted)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityIdentifier("question-skip")
        }
        .padding(.horizontal, 14)
        .padding(.top, 2)
    }

    private var headerTitle: String?
    {
        prompt.title?.nonBlank ?? prompt.questions.first?.header?.nonBlank
    }

    private func questionBody(_ question: Question) -> some View
    {
        VStack(alignment: .leading, spacing: 8) {
            if let header = question.header?.nonBlank, header != headerTitle {
                Text(verbatim: header).font(.caption).foregroundStyle(Mono.textMuted)
            }
            Text(verbatim: question.prompt).fontWeight(.medium).fixedSize(horizontal: false, vertical: true)
            if question.multiSelect {
                Text("Select all that apply")
                    .font(.caption)
                    .foregroundStyle(Mono.textMuted)
            }
            if !question.options.isEmpty {
                VStack(spacing: 8) {
                    ForEach(question.options, id: \.id) { option in
                        optionRow(option, question: question)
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
                    .background(Mono.fill, in: .mono(Mono.radiusRow))
                    .overlay { RoundedRectangle(cornerRadius: Mono.radiusRow).strokeBorder(Mono.stroke) }
            }
        }
    }

    private func optionRow(_ option: QuestionOption, question: Question) -> some View
    {
        let selected = answers.picks[question.id]?.contains(option.id) == true
        return Button {
            answers.pick(option.id, for: question.id, multiple: question.multiSelect)
            UISelectionFeedbackGenerator().selectionChanged()
        } label: {
            HStack(alignment: .top, spacing: 12) {
                ZStack {
                    let mark = RoundedRectangle.mono(question.multiSelect ? 5 : 9)
                    mark.fill(selected ? Mono.primary : .clear)
                    mark.strokeBorder(selected ? Mono.primary : Mono.strokeStrong, lineWidth: 1.5)
                    if selected {
                        Image(systemName: "checkmark")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(Mono.onPrimary)
                    }
                }
                .frame(width: 18, height: 18)
                .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: option.label)
                        .fontWeight(.medium)
                        .foregroundStyle(Mono.text)
                        .multilineTextAlignment(.leading)
                    if let detail = option.detail?.nonBlank {
                        Text(verbatim: detail)
                            .font(.caption)
                            .foregroundStyle(Mono.textMuted)
                            .multilineTextAlignment(.leading)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(selected ? Mono.fillStrong : Mono.surface, in: .mono(Mono.radiusRow))
            .overlay {
                RoundedRectangle(cornerRadius: Mono.radiusRow, style: .continuous)
                    .strokeBorder(selected ? Mono.strokeStrong : Mono.stroke)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(ChatButtonStyle())
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var actions: some View {
        HStack(spacing: 8) {
            Spacer(minLength: 0)
            Button {
                guard let run = key.runID, shown.settled else { return }
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                model.answer(runId: run, requestId: key.requestID, answers: answers.picks, custom: answers.custom)
            } label: {
                Text("Send").fontWeight(.semibold)
                    .padding(.horizontal, 16)
                    .frame(minWidth: 44, minHeight: 48)
                    .foregroundStyle(answers.isEmpty ? Mono.textFaint : Mono.onPrimary)
                    .background(answers.isEmpty ? Mono.fillStrong : Mono.primary, in: .mono(Mono.radiusRow))
            }
            .buttonStyle(ChatButtonStyle())
            .disabled(answers.isEmpty)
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
