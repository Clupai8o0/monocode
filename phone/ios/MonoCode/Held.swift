import MonoCore
import SwiftUI

/// A model of the shared core that lives as long as the page that made it.
final class Held<Model: AnyObject, Value>: ObservableObject {
    /// Nil when the machine is no longer on this phone.
    let model: Model?
    @Published private(set) var value: Value?
    private let close: @MainActor () -> Void
    private var following: Task<Void, Never>?

    private init<Flow: SkieSwiftFlowProtocol>(_ model: Model?, _ flow: Flow?, now: Value?, close: @escaping @MainActor () -> Void)
        where Flow.Element == Value, Flow.Failure == Never
    {
        self.model = model
        self.close = close
        value = now
        guard let flow else { return }
        following = Task { [weak self] in
            for await next in flow {
                guard let self else { return }
                value = next
            }
        }
    }

    deinit {
        following?.cancel()
        Task { @MainActor [close] in close() }
    }
}

extension Held where Model == ChangesModel, Value == ChangesState {
    convenience init(_ model: ChangesModel?)
    {
        self.init(model, model?.state, now: model?.state.value) { model?.close() }
    }
}

extension Held where Model == FilesModel, Value == FilesState {
    convenience init(_ model: FilesModel?)
    {
        self.init(model, model?.state, now: model?.state.value) { model?.close() }
    }
}

extension Held where Model == TerminalModel, Value == TerminalState {
    convenience init(_ model: TerminalModel?)
    {
        self.init(model, model?.state, now: model?.state.value) { model?.close() }
    }
}

extension Held where Model == NewProjectModel, Value == NewProjectState {
    convenience init(_ model: NewProjectModel?)
    {
        self.init(model, model?.state, now: model?.state.value) { model?.close() }
    }
}

/// A project's folder on a machine, or the copy of it that a chat works in.
struct WorkPlace: Hashable {
    let machineId: String
    let machine: String
    let projectId: String
    let name: String
    /// A chat's own copy. Nil is the project's folder.
    var cwd: String?
    let rights: ProjectRights

    init(_ project: FeedProject)
    {
        machineId = project.machineId
        machine = project.machine
        projectId = project.project.id
        name = project.project.displayName
        rights = project.rights
    }
}

/// In place of a list: that it is on its way, why it isn't there, or that there is nothing in it.
struct PageNote: View {
    let text: String
    var again: (() -> Void)?

    var body: some View {
        VStack(spacing: 4) {
            Text(verbatim: text)
                .font(.subheadline)
                .foregroundStyle(Mono.textMuted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            if let again {
                Button(action: again) {
                    Text("Try again")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Mono.link)
                        .frame(minWidth: 88, minHeight: 44)
                        .contentShape(Rectangle())
                }
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 40)
        .padding(.top, 48)
        .padding(.bottom, 24)
    }
}

struct PageSpinner: View {
    var body: some View {
        ProgressView()
            .tint(Mono.textMuted)
            .frame(maxWidth: .infinity)
            .padding(.top, 60)
    }
}

/// One line of code with its number. It wraps, because a phone is too narrow to read sideways.
struct CodeLine: View {
    let number: String
    let text: String
    var color = Mono.textMuted

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(verbatim: number)
                .foregroundStyle(Mono.textFaint)
                .lineLimit(1)
                .frame(minWidth: 34, alignment: .trailing)
            Text(verbatim: text.isEmpty ? " " : text)
                .foregroundStyle(color)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(.system(.footnote, design: .monospaced))
        .padding(.leading, 12)
        .padding(.trailing, 16)
        .padding(.vertical, 3)
        // Beyond this a line of code breaks after every other word.
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    }
}
