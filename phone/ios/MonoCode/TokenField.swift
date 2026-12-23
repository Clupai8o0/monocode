import SwiftUI

// Secure entry triggers Password AutoFill even with a one-time-code content type.
// Keep only the mask in the text field while hidden, including during paste.
struct TokenField: UIViewRepresentable {
    @Binding var text: String
    let secure: Bool
    let focused: Bool
    let editing: (Bool) -> Void
    let next: () -> Void

    func makeCoordinator() -> Coordinator
    {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> UITextField
    {
        let field = UITextField()
        field.delegate = context.coordinator
        field.textContentType = .oneTimeCode
        field.keyboardType = .asciiCapable
        field.returnKeyType = .next
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartDashesType = .no
        field.smartQuotesType = .no
        field.inlinePredictionType = .no
        field.writingToolsBehavior = .none
        field.textColor = UIColor(Mono.text)
        field.tintColor = UIColor(Mono.accent)
        let font = UIFont.monospacedSystemFont(ofSize: 15, weight: .regular)
        field.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: font)
        field.adjustsFontForContentSizeCategory = true
        field.setContentHuggingPriority(.defaultLow, for: .vertical)
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.accessibilityIdentifier = "pair-token"
        field.accessibilityLabel = "Token"
        return field
    }

    func updateUIView(_ field: UITextField, context: Context)
    {
        context.coordinator.input = self
        if field.text != displayText {
            let selection = field.selectedTextRange
            field.text = displayText
            field.selectedTextRange = selection
        }
        if focused && !field.isFirstResponder && field.window != nil {
            field.becomeFirstResponder()
        }
    }

    private var displayText: String {
        secure ? String(repeating: "•", count: text.utf16.count) : text
    }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var input: TokenField

        init(_ input: TokenField)
        {
            self.input = input
        }

        func textField(_ field: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool
        {
            guard let edit = Range(range, in: input.text) else {
                return false
            }
            input.text.replaceSubrange(edit, with: string)
            field.text = input.displayText
            if let cursor = field.position(from: field.beginningOfDocument, offset: range.location + string.utf16.count) {
                field.selectedTextRange = field.textRange(from: cursor, to: cursor)
            }
            return false
        }

        func textFieldDidBeginEditing(_ textField: UITextField)
        {
            if !input.focused {
                input.editing(true)
            }
        }

        func textFieldDidEndEditing(_ textField: UITextField)
        {
            input.editing(false)
        }

        func textFieldShouldReturn(_ textField: UITextField) -> Bool
        {
            input.next()
            return false
        }
    }
}
