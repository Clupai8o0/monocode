import MonoCore
import SwiftUI

struct ProjectsScreen: View {
    @EnvironmentObject private var state: AppState
    @LocalState private var removing = false

    var body: some View {
        PhoneList(items: state.projects, id: \.id, identifier: "projects-list") { project in
            let machine = project.machineLabel(hostName: state.hostName)
            Button {
                state.model.openProject(project: project)
            } label: {
                ProjectRow(project: project, machine: machine, reachable: project.isReachable(over: state.link))
            }
            .buttonStyle(ListRowStyle(minimumHeight: 66))
            .accessibilityLabel(project.displayName)
            .accessibilityValue("\(machine), \(project.cwd)")
            .accessibilityIdentifier("project-row-\(project.id)")
            .onAppear(perform: state.firstProjectAppeared)
        } empty: {
            VStack(spacing: 12) {
                ProjectMascotView(cwd: "/placeholder", size: 40)
                    .opacity(0.45)
                Text("No projects on this host yet.")
                Text("Add a project from the Mac app.")
                    .font(.caption)
                    .foregroundStyle(Mono.textMuted)
            }
        } header: {
            Text("Projects")
                .font(.caption)
                .foregroundStyle(Mono.textMuted)
                .textCase(nil)
                .padding(.horizontal, 24)
                .padding(.bottom, 4)
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                hostTitle
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    state.model.openRecall()
                } label: {
                    Image(systemName: "rectangle.on.rectangle.angled")
                        .font(.body.weight(.medium))
                        .foregroundStyle(Mono.text)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Recall")
                .accessibilityIdentifier("recall")
            }
            .plainBarItem()
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if state.machines.count > 1 {
                        Section("Machines") {
                            ForEach(state.machines, id: \.id, content: machineButton)
                        }
                    }
                    Button("Connect another machine", systemImage: "plus") { state.addingMachine = true }
                    Button("Remove this machine", systemImage: "trash", role: .destructive) { removing = true }
                } label: {
                    Group {
                        if state.pairingBusy {
                            ProgressView().controlSize(.small).tint(Mono.textMuted)
                        } else {
                            Image(systemName: "ellipsis").foregroundStyle(Mono.textMuted)
                        }
                    }
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel("⋯")
                .accessibilityHint("More options")
                .accessibilityInputLabels(["More"])
                .accessibilityIdentifier("more")
            }
            .plainBarItem()
        }
        .background(PopGesture())
        .confirmationDialog(Text(verbatim: "Remove \(state.hostName)?"), isPresented: $removing, titleVisibility: .visible) {
            Button("Remove", role: .destructive) { state.model.unpair() }
        } message: {
            Text("Its chats stay on it. To use it here again you need a new code from it.")
        }
    }

    private func machineButton(_ machine: PhoneMachine) -> some View
    {
        let twin = state.machines.contains { $0.id != machine.id && $0.name == machine.name }
        return Button {
            state.model.openMachine(id: machine.id)
        } label: {
            if machine.current {
                Label(machine.name, systemImage: "checkmark")
            } else {
                Text(verbatim: machine.name)
            }
            if twin {
                Text(verbatim: machine.detail)
            }
        }
        .accessibilityAddTraits(machine.current ? .isSelected : [])
        .accessibilityIdentifier("machine-\(machine.id)")
    }

    private var hostTitle: some View {
        let status: (Color, String) = switch onEnum(of: state.link) {
        case .connecting: (Mono.textFaint, "Connecting")
        case .online: (Mono.accent, "Online")
        case .offline: (Mono.needsYou, "Offline")
        case .unauthorized: (Mono.error, "Unpaired")
        }
        return HStack(spacing: 8) {
            Circle()
                .fill(status.0)
                .frame(width: 8, height: 8)
                .accessibilityHidden(true)
            Text(verbatim: state.hostName)
                .font(.headline)
                .foregroundStyle(Mono.text)
                .lineLimit(1)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(state.hostName)
        .accessibilityValue(status.1)
        .accessibilityAddTraits(.isHeader)
    }
}

extension HostProject {
    var displayName: String { name.nonBlank ?? cwd }

    // `machine.online` is the hub's last word, so it says nothing once the hub is out of reach.
    func isReachable(over link: any MonoCore.Link) -> Bool
    {
        link is LinkOnline && machine?.online != false
    }
}

private struct ProjectRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let project: HostProject
    let machine: String
    let reachable: Bool

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            ProjectMascotView(cwd: project.cwd, size: 40)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: project.displayName)
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(Mono.text)
                    .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                    .truncationMode(project.name.nonBlank == nil ? .head : .tail)
                HStack(spacing: 6) {
                    Circle()
                        .strokeBorder(reachable ? Color.clear : Mono.textMuted, lineWidth: 1)
                        .background(Circle().fill(reachable ? Mono.accent : Color.clear))
                        .frame(width: 6, height: 6)
                        .accessibilityHidden(true)
                    Text(verbatim: machine)
                        .foregroundStyle(Mono.textMuted)
                        .layoutPriority(1)
                    Text(verbatim: project.cwd)
                        .foregroundStyle(Mono.textMuted)
                        .truncationMode(.head)
                }
                .font(.caption)
                .lineLimit(1)
            }
        }
    }
}
