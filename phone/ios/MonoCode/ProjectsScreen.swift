import MonoCore
import SwiftUI

struct ProjectsScreen: View {
    @EnvironmentObject private var state: AppState

    var body: some View {
        PhoneList(items: state.projects, id: \.id, identifier: "projects-list") { project in
            let machine = project.machineLabel(hostName: state.hostName)
            Button {
                state.model.openProject(project: project)
            } label: {
                ProjectRow(project: project, machine: machine)
            }
            .buttonStyle(ListRowStyle(minimumHeight: 66))
            .accessibilityLabel(project.displayName)
            .accessibilityValue("\(machine), \(project.cwd)")
            .accessibilityIdentifier("project-row-\(project.id)")
            .onAppear(perform: state.firstProjectAppeared)
        } empty: {
            Text("No projects on this host yet.")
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
                    Text("Recall")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Mono.accent)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityIdentifier("recall")
            }
            .plainBarItem()
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("Unpair", role: .destructive) { state.model.unpair() }
                } label: {
                    Image(systemName: "ellipsis")
                        .foregroundStyle(Mono.textMuted)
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
}

private struct ProjectRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let project: HostProject
    let machine: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: project.displayName)
                .font(.callout.weight(.medium))
                .foregroundStyle(Mono.text)
                .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                .truncationMode(project.name.nonBlank == nil ? .head : .tail)
            HStack(spacing: 8) {
                Text(verbatim: machine)
                    .foregroundStyle(project.machine?.online == false ? Mono.textMuted : Mono.accent)
                    .layoutPriority(1)
                Text(verbatim: project.cwd)
                    .foregroundStyle(Mono.textFaint)
                    .truncationMode(.head)
            }
            .font(.caption)
            .lineLimit(1)
        }
    }
}
