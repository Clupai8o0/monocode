import MonoCore
import SwiftUI

struct NewSessionSheet: View {
    @EnvironmentObject private var app: AppState
    @StateObject private var message: FirstMessage
    @LocalState private var state: NewSessionState
    @LocalState private var footerHeight: CGFloat?

    init(initial: NewSessionState, model: any PhoneModel)
    {
        _state = LocalState(initialValue: initial)
        _message = StateObject(wrappedValue: FirstMessage(key: initial.draftKey, model: model))
    }

    var body: some View {
        NavigationStack {
            GeometryReader { space in
                let available = space.size.height
                let limit = max(0, available - min(64, available * 0.22))
                VStack(spacing: 0) {
                    ScrollView {
                        catalog
                            .padding(.vertical, 20)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .disabled(state.starting)
                    ScrollView {
                        footer
                            .padding(.top, 16)
                            .padding(.bottom, 20)
                            .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { footerHeight = $0 }
                    }
                    .scrollBounceBehavior(.basedOnSize)
                    .frame(height: min(footerHeight ?? limit, limit))
                }
                .padding(.horizontal, 20)
                .font(.subheadline)
                .foregroundStyle(Mono.text)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("new-session-sheet")
            }
            .background(Mono.surface)
            .navigationTitle("New session")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Mono.surface, for: .navigationBar)
            .toolbarBackgroundVisibility(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(action: app.closeSheet) {
                        Text("Close")
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .disabled(state.starting)
                }
                .plainBarItem()
            }
        }
        .tint(Mono.accent)
        .presentationBackground(Mono.surface)
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(state.starting)
        .onChange(of: app.newSession, initial: true) { _, next in
            // Keep the last complete page on screen during dismissal.
            if let next { state = next }
        }
    }

    @ViewBuilder private var catalog: some View {
        if let catalog = state.catalog {
            VStack(alignment: .leading, spacing: 20) {
                let empty = state.harnesses.isEmpty && !state.loading
                if empty {
                    Text("This host has no harness with models.").foregroundStyle(Mono.textMuted)
                } else if let pick = state.pick {
                    SessionPickers(model: app.model, catalog: catalog, harnesses: state.harnesses, pick: pick)
                }
                if empty || state.pick != nil {
                    let missing = catalog.errors.keys.filter { !state.harnesses.contains($0) }
                    if !missing.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(missing.sorted(), id: \.self) { harness in
                                let label = NewSessionKt.HARNESS_LABELS[harness] ?? harness
                                Text(verbatim: "\(label): \(catalog.errors[harness] ?? "")")
                                    .font(.footnote)
                                    .foregroundStyle(Mono.textFaint)
                                    .lineLimit(empty ? 3 : 2)
                            }
                        }
                    }
                }
                if state.loading {
                    Text("Refreshing…").font(.caption).foregroundStyle(Mono.textFaint)
                }
            }
        } else if state.loading {
            HStack(spacing: 12) {
                ProgressView()
                Text("Loading models…").foregroundStyle(Mono.textMuted)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 12)
        }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 20) {
            if state.catalog != nil {
                SessionGroup(label: "First message (optional)") {
                    MessageField(delegate: message, text: message.text, identifier: "new-session-message",
                                 label: "First message (optional)", lines: 5, editable: !state.starting) {
                        message.field = $0
                    }
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(Mono.surfaceRaised, in: .rect(cornerRadius: 12))
                    .overlay {
                        if message.focused {
                            RoundedRectangle(cornerRadius: 12).strokeBorder(Mono.accent)
                                .allowsHitTesting(false)
                        }
                    }
                }
            }
            if let error = state.loadError {
                HStack(spacing: 12) {
                    Text(verbatim: error).foregroundStyle(Mono.error).frame(maxWidth: .infinity, alignment: .leading)
                    Button(action: app.model.openNewSession) {
                        Text("Try again").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                    }
                    .foregroundStyle(Mono.accent)
                    .accessibilityIdentifier("new-session-retry")
                    .disabled(state.starting)
                }
            }
            if let error = state.error {
                Text(verbatim: error).foregroundStyle(Mono.error)
            }
            Button {
                guard let current = app.model.newSession.value, current.pick != nil, !current.starting else { return }
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                app.model.startNewSession(firstMessage: message.field?.text ?? message.text)
            } label: {
                if state.starting {
                    ProgressView().controlSize(.small).tint(Mono.textFaint).accessibilityLabel("Starting session")
                } else {
                    Text("Start")
                }
            }
            .buttonStyle(FilledButtonStyle())
            .disabled(state.starting || state.pick == nil)
            .accessibilityIdentifier("new-session-start")
        }
    }
}

private final class FirstMessage: NSObject, ObservableObject, UITextViewDelegate {
    private let key: String
    private let model: any PhoneModel
    weak var field: UITextView?
    @Published private(set) var text: String
    @Published private(set) var focused = false

    init(key: String, model: any PhoneModel)
    {
        self.key = key
        self.model = model
        text = model.draft(sessionId: key)
    }

    func textViewDidBeginEditing(_ textView: UITextView)
    {
        focused = true
    }

    func textViewDidEndEditing(_ textView: UITextView)
    {
        focused = false
    }

    func textViewDidChange(_ textView: UITextView)
    {
        guard let sheet = model.newSession.value, sheet.draftKey == key, !sheet.starting else { return }
        text = textView.text
        textView.accessibilityValue = text
        model.saveDraft(sessionId: key, text: text)
    }
}
