import MonoCore
import SwiftUI

struct TerminalPage: View {
    @EnvironmentObject private var state: AppState
    let place: WorkPlace
    @StateObject private var terminal: Held<TerminalModel, TerminalState>
    @LocalState private var ending = false

    init(place: WorkPlace, model: any PhoneModel)
    {
        self.place = place
        _terminal = StateObject(wrappedValue: Held(model.terminal(machineId: place.machineId, projectId: place.projectId, cwd: place.cwd)))
    }

    var body: some View {
        VStack(spacing: 0) {
            if let model = terminal.model, let now = terminal.value {
                Shell(model: model)
                    // Its own letters stay clear of the edge of the screen.
                    .padding(.horizontal, 10)
                    .padding(.top, 6)
                if let line = line(now) {
                    HStack(spacing: 12) {
                        Text(verbatim: line)
                            .font(.subheadline)
                            .foregroundStyle(now.problem == nil ? Mono.textMuted : Mono.error)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        if now.ended || now.problem != nil {
                            Button(action: model.another) {
                                Text(now.ended ? "New terminal" : "Try again")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(Mono.link)
                                    .frame(minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .accessibilityIdentifier("terminal-again")
                        }
                    }
                    .padding(.horizontal, 16)
                    .frame(minHeight: 48)
                    .background(Mono.surface)
                    .accessibilityElement(children: .contain)
                    .onChange(of: line, initial: true) { _, line in AccessibilityNotification.Announcement(line).post() }
                }
            } else {
                PageNote(text: "\(place.machine) is no longer on this phone.")
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(SwiftUI.Color(red: 0.039, green: 0.039, blue: 0.043))
        .pageBar(title: "Terminal", subtitle: "\(place.name) · \(place.machine)", depth: state.path.count) {
            if let model = terminal.model, let now = terminal.value {
                if now.id != nil {
                    more(model, now)
                }
                Button(action: model.another) { icon("plus") }
                    .buttonStyle(ChatButtonStyle())
                    .disabled(now.id == nil)
                    .accessibilityLabel("New terminal")
                    .accessibilityIdentifier("terminal-new")
            }
        }
        .confirmationDialog("End this terminal?", isPresented: $ending, titleVisibility: .visible) {
            Button("End it", role: .destructive) {
                terminal.model?.end()
                state.back(from: state.path.count)
            }
        } message: {
            Text("What runs in it stops. Going back leaves it running.")
        }
    }

    private func line(_ now: TerminalState) -> String?
    {
        if let problem = now.problem { return problem }
        if now.offline { return "\(place.machine) can't be reached. It goes on there." }
        return now.ended ? "This terminal has ended." : nil
    }

    private func more(_ model: TerminalModel, _ now: TerminalState) -> some View
    {
        Menu {
            if now.all.count > 1 {
                ForEach(Array(now.all.enumerated()), id: \.element) { place, id in
                    Button { model.pick(id: id) } label: {
                        if id == now.id {
                            Label("Terminal \(place + 1)", systemImage: "checkmark")
                        } else {
                            Text("Terminal \(place + 1)")
                        }
                    }
                }
            }
            if !now.ended {
                Button("End this terminal", systemImage: "xmark", role: .destructive) { ending = true }
                    .tint(Mono.error)
            }
        } label: {
            icon("ellipsis")
        }
        .accessibilityLabel("More")
        .accessibilityIdentifier("terminal-more")
    }

    private func icon(_ symbol: String) -> some View
    {
        Image(systemName: symbol)
            .font(.system(size: 20, weight: .medium))
            .foregroundStyle(Mono.text)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }
}

private struct Shell: UIViewRepresentable {
    let model: TerminalModel

    func makeUIView(context: Context) -> ShellView
    {
        ShellView(model: model)
    }

    func updateUIView(_ view: ShellView, context: Context)
    {
    }

    static func dismantleUIView(_ view: ShellView, coordinator: Void)
    {
        // It draws on a clock that holds on to it.
        view.updateUiClosed()
    }
}
