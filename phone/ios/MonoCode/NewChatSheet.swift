import MonoCore
import SwiftUI

struct NewChatSheet: View {
    @EnvironmentObject private var app: AppState
    @EnvironmentObject private var board: FeedState
    @StateObject private var message: FirstMessage
    @LocalState private var state: NewSessionState
    @LocalState private var pickingModel = false

    init(initial: NewSessionState, model: any PhoneModel)
    {
        _state = LocalState(initialValue: initial)
        _message = StateObject(wrappedValue: FirstMessage(key: initial.draftKey, model: model))
    }

    var body: some View {
        VStack(spacing: 0) {
            bar
            MessageField(delegate: message, text: message.text, identifier: "new-chat-message", label: "Message",
                         editable: !state.starting, style: .title2, insets: UIEdgeInsets(top: 12, left: 20, bottom: 12, right: 20),
                         fills: true, focuses: true) { message.field = $0 }
                .overlay(alignment: .topLeading) {
                    if message.text.isEmpty {
                        MessagePlaceholder(text: "What should it do?", font: .title2)
                            .padding(.horizontal, 20)
                            .padding(.vertical, 12)
                    }
                }
            VStack(alignment: .leading, spacing: 12) {
                problems
                ChipFlow(spacing: 8) { chips }
                    .disabled(state.starting)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 12)
        }
        .foregroundStyle(Mono.text)
        .tint(Mono.accent)
        .presentationBackground(Mono.surface)
        .presentationDetents([.large])
        .interactiveDismissDisabled(state.starting)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("new-chat-sheet")
        .sheet(isPresented: $pickingModel) {
            if let catalog = state.catalog, let pick = state.pick {
                ModelSheet(model: app.model, catalog: catalog, harnesses: state.harnesses, pick: pick)
            }
        }
        .onChange(of: app.newSession, initial: true) { _, next in
            // Keep the last complete page on screen during dismissal.
            if let next { state = next }
        }
    }

    private var ready: Bool { message.text.nonBlank != nil && state.pick != nil && !state.starting }

    private var bar: some View {
        ZStack {
            Text("New chat")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            HStack {
                CloseButton(action: app.closeSheet)
                    .disabled(state.starting)
                Spacer()
                Button(action: start) {
                    Group {
                        if state.starting {
                            ProgressView().tint(Mono.textMuted)
                        } else {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 18, weight: .semibold))
                                .foregroundStyle(ready ? Mono.onPrimary : Mono.textFaint)
                        }
                    }
                    .frame(width: 44, height: 44)
                    .background(ready ? Mono.primary : Mono.surfaceRaised, in: Circle())
                    .contentShape(Circle())
                }
                .buttonStyle(ChatButtonStyle())
                .disabled(!ready)
                .accessibilityLabel(state.starting ? "Starting the chat" : "Start")
                .accessibilityIdentifier("new-chat-start")
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 14)
        .padding(.bottom, 4)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }

    private func start()
    {
        guard let current = app.model.newSession.value, current.pick != nil, !current.starting else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        app.model.startNewSession(firstMessage: message.field?.text ?? message.text)
    }

    // MARK: - What went wrong

    @ViewBuilder private var problems: some View {
        if let error = state.error {
            problem(error)
        }
        if let error = state.loadError {
            HStack(spacing: 12) {
                problem(error)
                Spacer(minLength: 0)
                Button(action: app.model.openNewSession) {
                    Text("Try again")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Mono.link)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .disabled(state.starting)
                .accessibilityIdentifier("new-chat-retry")
            }
        }
        if let catalog = state.catalog, state.harnesses.isEmpty, !state.loading {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: "No agent on \(state.project?.machine ?? "this machine") is ready.")
                    .font(.subheadline)
                AgentErrors(catalog: catalog, offered: [])
            }
        }
    }

    private func problem(_ text: String) -> some View
    {
        Text(verbatim: text)
            .font(.subheadline)
            .foregroundStyle(Mono.error)
            .fixedSize(horizontal: false, vertical: true)
    }

    // MARK: - Where it runs, and on what

    private struct Place: Hashable {
        let machineId: String
        let name: String

        init(_ project: FeedProject)
        {
            machineId = project.machineId
            name = project.machine
        }
    }

    @ViewBuilder private var chips: some View {
        let all = board.feed.projects
        if let selected = state.project {
            let project = all.first { $0.id == selected.id } ?? selected
            let place = Place(project)
            Menu {
                ForEach(all.filter { Place($0) == place }, id: \.id) { option in
                    choice(option.project.displayName, on: option.id == project.id) { move(to: option) }
                }
            } label: {
                Chip(title: project.project.displayName) {
                    ProjectMascotView(picture: ProjectMascot(project: project.project), size: 24)
                }
            }
            .accessibilityLabel("Project: \(project.project.displayName)")
            .accessibilityIdentifier("new-chat-project")
            let places = all.map(Place.init).reduce(into: [Place]()) { if !$0.contains($1) { $0.append($1) } }
            if places.count > 1 {
                Menu {
                    ForEach(places, id: \.self) { option in
                        choice(option.name, on: option == place) {
                            let there = all.filter { Place($0) == option }
                            if let next = there.first(where: { $0.project.displayName == project.project.displayName }) ?? there.first {
                                move(to: next)
                            }
                        }
                    }
                } label: {
                    Chip(title: project.machine) { Image(systemName: "desktopcomputer") }
                }
                .accessibilityLabel("Machine: \(project.machine)")
                .accessibilityIdentifier("new-chat-machine")
            }
        }
        if let pick = state.pick, let catalog = state.catalog {
            let title = modelTitle(pick, catalog)
            Button { pickingModel = true } label: {
                Chip(title: title) { HarnessIcon(harness: pick.harness, size: 18) }
            }
            .buttonStyle(ChatButtonStyle())
            .accessibilityLabel("Model: \(title)")
            .accessibilityIdentifier("new-chat-model")
            permission(pick)
        } else if state.loading {
            HStack(spacing: 8) {
                Spinner(size: 14)
                Text("Loading models")
            }
            .font(.subheadline)
            .foregroundStyle(Mono.textMuted)
            .padding(.horizontal, 12)
            .frame(minHeight: 42)
        }
    }

    /// In sight before the first message goes: the last choice comes back by itself, full access too.
    private func permission(_ pick: NewSessionPick) -> some View
    {
        let mode = Permission(pick.runtimeMode)
        return Menu {
            ForEach(NewSessionKt.RUNTIME_MODES, id: \.self) { option in
                choice(Permission(option).chip, on: option == pick.runtimeMode) {
                    UISelectionFeedbackGenerator().selectionChanged()
                    app.model.pickNewSession(pick: NewSessionPicker.shared.withRuntimeMode(pick: pick, mode: option))
                }
            }
        } label: {
            Chip(title: mode.chip) {
                Image(systemName: mode.symbol).foregroundStyle(mode.all ? Mono.needsYou : Mono.text)
            }
        }
        .accessibilityLabel("May do without asking: \(mode.name)")
        .accessibilityIdentifier("new-chat-permission")
    }

    private func choice(_ name: String, on: Bool, pick: @escaping () -> Void) -> some View
    {
        Button {
            if !on { pick() }
        } label: {
            if on {
                Label(name, systemImage: "checkmark")
            } else {
                Text(verbatim: name)
            }
        }
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func move(to project: FeedProject)
    {
        UISelectionFeedbackGenerator().selectionChanged()
        app.model.openNewChat(project: project)
    }

    private func modelTitle(_ pick: NewSessionPick, _ catalog: ModelCatalog) -> String
    {
        let picker = NewSessionPicker.shared
        guard let model = picker.model(pick: pick, catalog: catalog) else { return DisplayNames.agent(pick.harness) }
        guard let setting = picker.effortSetting(model: model), let value = pick.modelSettings[setting.id] else {
            return model.name
        }
        let effort = setting.options.first { $0.value == value }?.label ?? EffortLevel.name(for: value)
        return "\(model.name) · \(effort)"
    }
}

/// What a chat may do without asking first.
struct Permission {
    private let mode: String

    init(_ mode: String)
    {
        self.mode = mode
    }

    var all: Bool { mode == "full-access" }

    /// Under "May do without asking".
    var name: String {
        switch mode {
        case "supervised": "Nothing"
        case "auto-accept-edits": "Edit files"
        case "auto": "Auto"
        case "full-access": "Everything"
        default: NewSessionKt.RUNTIME_MODE_LABELS[mode] ?? mode
        }
    }

    /// By itself.
    var chip: String {
        switch mode {
        case "supervised": "Asks first"
        case "auto-accept-edits": "Edits files"
        default: NewSessionKt.RUNTIME_MODE_LABELS[mode] ?? mode
        }
    }

    var symbol: String {
        switch mode {
        case "supervised": "hand.raised"
        case "auto-accept-edits": "pencil"
        case "full-access": "bolt.fill"
        default: "wand.and.stars"
        }
    }
}

struct CloseButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Mono.text)
                .frame(width: 36, height: 36)
                .background(Mono.surfaceRaised, in: Circle())
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(ChatButtonStyle())
        .accessibilityLabel("Close")
        .accessibilityIdentifier("close")
    }
}

struct Chip<Icon: View>: View {
    let title: String
    @ViewBuilder let icon: () -> Icon

    var body: some View {
        HStack(spacing: 8) {
            icon()
            Text(verbatim: title)
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
            Image(systemName: "chevron.down")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(Mono.textFaint)
        }
        .foregroundStyle(Mono.text)
        .padding(.horizontal, 14)
        .frame(minHeight: 44)
        .background(Mono.surfaceRaised, in: Capsule())
        .contentShape(Capsule())
    }
}

/// As many as fit on a line, then the next line.
private struct ChipFlow: Layout {
    let spacing: CGFloat

    private func frames(_ width: CGFloat, _ subviews: Subviews) -> [CGRect]
    {
        var x: CGFloat = 0
        var y: CGFloat = 0
        var line: CGFloat = 0
        return subviews.map { subview in
            let size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0 && x + size.width > width {
                x = 0
                y += line + spacing
                line = 0
            }
            defer {
                x += size.width + spacing
                line = max(line, size.height)
            }
            return CGRect(origin: CGPoint(x: x, y: y), size: size)
        }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize
    {
        let width = proposal.width ?? .infinity
        let frames = frames(width, subviews)
        return CGSize(width: width.isFinite ? width : frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ())
    {
        for (subview, frame) in zip(subviews, frames(bounds.width, subviews)) {
            subview.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                          proposal: ProposedViewSize(frame.size))
        }
    }
}

private final class FirstMessage: NSObject, ObservableObject, UITextViewDelegate {
    private let key: String
    private let model: any PhoneModel
    weak var field: UITextView?
    @Published private(set) var text: String

    init(key: String, model: any PhoneModel)
    {
        self.key = key
        self.model = model
        text = model.draft(sessionId: key)
    }

    func textViewDidChange(_ textView: UITextView)
    {
        guard let sheet = model.newSession.value, sheet.draftKey == key, !sheet.starting else { return }
        text = textView.text
        textView.accessibilityValue = text
        model.saveDraft(sessionId: key, text: text)
    }
}
