import MonoCore
import SwiftUI

struct SessionsScreen: View {
    @EnvironmentObject private var state: AppState
    let project: HostProject

    var body: some View {
        VStack(spacing: 0) {
            OfflineMachineLine(projectID: project.id)
            TimelineView(.periodic(from: .now, by: 60)) { timeline in
                PhoneList(items: state.sessions, id: \.id, identifier: "sessions-list") { summary in
                    SessionRow(projectId: project.id, summary: summary, now: timeline.date, model: state.model) {
                        state.open(summary)
                    }
                } empty: {
                    VStack(spacing: 12) {
                        IconTile(size: 40) {
                            Image(systemName: "terminal")
                                .foregroundStyle(Mono.textMuted)
                        }
                        Text("No sessions yet.")
                            .accessibilityIdentifier("sessions-empty")
                        Button(action: state.model.openNewSession) {
                            Text("Start one")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Mono.onPrimary)
                                .padding(.horizontal, 20)
                                .padding(.vertical, 10)
                                .background(Mono.primary, in: .mono(Mono.radiusField))
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                    }
                }
            }
        }
        .background(Mono.background)
        .backBar(title: project.displayName, truncation: project.name.nonBlank == nil ? .head : .tail) {
            ProjectMascotView(cwd: project.cwd, size: 22)
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button(action: state.model.openNewSession) {
                    SquareIcon(symbol: "plus", ready: true)
                }
                .buttonStyle(ChatButtonStyle())
                .accessibilityLabel("New")
                .accessibilityIdentifier("new-session")
            }
            .plainBarItem()
        }
    }
}

private enum SessionStatus: String {
    case needsYou = "Needs you"
    case running = "Running"
    case stopped = "Stopped"

    init?(_ summary: SessionSummary)
    {
        if summary.needsInput {
            self = .needsYou
        } else if summary.status == "running" {
            self = .running
        } else if summary.status == "interrupted" {
            self = .stopped
        } else {
            return nil
        }
    }

    @ViewBuilder var indicator: some View {
        switch self {
        case .needsYou:
            Text(rawValue)
                .font(.caption2.weight(.medium))
                .foregroundStyle(Mono.needsYou)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(Mono.needsYou.opacity(0.16), in: Capsule())
        case .running:
            HStack(spacing: 6) {
                RunningDot(size: 7)
                Text(rawValue).font(.caption2).foregroundStyle(Mono.textMuted)
            }
        case .stopped:
            Text(rawValue)
                .font(.caption2)
                .foregroundStyle(Mono.textMuted)
        }
    }
}

private struct SessionRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let projectId: String
    let summary: SessionSummary
    let now: Date
    let model: any PhoneModel
    let open: () -> Void

    private var age: String? {
        guard summary.updatedAt > 0 else {
            return nil
        }
        let minutes = max(0, Int64(now.timeIntervalSince1970 * 1000) - summary.updatedAt) / 60_000
        return switch minutes {
        case 0: "now"
        case 1..<60: "\(minutes)m"
        case 60..<1440: "\(minutes / 60)h"
        default: "\(minutes / 1440)d"
        }
    }

    var body: some View {
        let title = DisplayNames.sessionTitle(summary.title, harness: summary.harness)
        let spokenMetadata = [summary.harness.nonBlank, summary.model?.nonBlank, summary.branch?.nonBlank, age]
            .compactMap { $0 }.joined(separator: " · ")
        let status = SessionStatus(summary)
        let value = [spokenMetadata.nonBlank, status?.rawValue, summary.pinned ? "Pinned" : nil]
            .compactMap { $0 }.joined(separator: ", ")
        let modelName = DisplayNames.modelName(model: model, projectId: projectId,
                                               harness: summary.harness, modelId: summary.model)

        Button(action: open) {
            label(title: title, modelName: modelName, status: status, age: age)
        }
        .buttonStyle(SessionRowButtonStyle(highlighted: summary.needsInput))
        .accessibilityLabel(title)
        .accessibilityValue(value)
        .accessibilityIdentifier("session-row-\(summary.id)")
    }

    private func label(title: String, modelName: String, status: SessionStatus?, age: String?) -> some View
    {
        let large = typeSize.isAccessibilitySize
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                HarnessIcon(harness: summary.harness, size: 14)
                Text(verbatim: modelName)
                    .font(.caption)
                    .foregroundStyle(Mono.textMuted)
                    .lineLimit(1)
                Spacer(minLength: 8)
                if let status, !large {
                    status.indicator
                } else if let age {
                    Text(verbatim: age)
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(Mono.textMuted)
                }
            }
            Text(verbatim: title)
                .font(.subheadline.weight(.semibold))
                .lineSpacing(2)
                .foregroundStyle(Mono.text)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            if let branch = summary.branch?.nonBlank {
                HStack(spacing: 8) {
                    Image(systemName: "arrow.triangle.branch")
                        .font(.caption2)
                        .foregroundStyle(Mono.textMuted)
                    Text(verbatim: branch)
                        .font(.caption)
                        .foregroundStyle(Mono.textMuted)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if summary.pinned {
                        Spacer(minLength: 0)
                        Image(systemName: "pin.fill")
                            .font(.caption2)
                            .foregroundStyle(Mono.textMuted)
                            .accessibilityHidden(true)
                    }
                }
            } else if summary.pinned {
                HStack {
                    Spacer(minLength: 0)
                    Image(systemName: "pin.fill")
                        .font(.caption2)
                        .foregroundStyle(Mono.textMuted)
                        .accessibilityHidden(true)
                }
            }
            if large, let status {
                status.indicator
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 8)
    }
}
