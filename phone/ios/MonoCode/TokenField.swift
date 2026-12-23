import SwiftUI

// Keep the same first responder when Show/Hide changes the secure-entry mode.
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
        field.addTarget(context.coordinator, action: #selector(Coordinator.changed), for: .editingChanged)
        field.textContentType = .oneTimeCode
        field.isSecureTextEntry = secure
        field.keyboardType = .asciiCapable
        field.returnKeyType = .next
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartDashesType = .no
        field.smartQuotesType = .no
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
        if field.isSecureTextEntry != secure {
            let selection = field.selectedTextRange
            field.isSecureTextEntry = secure
            field.text = text
            field.selectedTextRange = selection
        } else if field.text != text {
            field.text = text
        }
        if focused && !field.isFirstResponder && field.window != nil {
            field.becomeFirstResponder()
        }
    }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var input: TokenField

        init(_ input: TokenField)
        {
            self.input = input
        }

        @objc func changed(_ field: UITextField)
        {
            input.text = field.text ?? ""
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
