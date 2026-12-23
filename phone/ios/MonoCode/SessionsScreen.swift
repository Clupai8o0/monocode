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
                    SessionRow(summary: summary, now: timeline.date) {
                        state.model.openSession(summary: summary)
                    }
                } empty: {
                    VStack(spacing: 12) {
                        Text("No sessions yet.")
                            .accessibilityIdentifier("sessions-empty")
                        Button(action: state.model.openNewSession) {
                            Text("Start one")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(Mono.accent)
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                    }
                }
            }
        }
        .background(Mono.background)
        .backBar(title: project.displayName, truncation: project.name.nonBlank == nil ? .head : .tail)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button(action: state.model.openNewSession) {
                    Text("New")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Mono.accent)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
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
            RunningDot()
        case .stopped:
            Text(rawValue)
                .font(.caption2)
                .foregroundStyle(Mono.textMuted)
        }
    }
}

private struct SessionRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let summary: SessionSummary
    let now: Date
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
        let title = summary.title.nonBlank ?? "Untitled session"
        let metadata = [summary.harness.nonBlank, summary.model?.nonBlank, summary.branch?.nonBlank, age]
            .compactMap { $0 }.joined(separator: " · ")
        let status = SessionStatus(summary)
        let value = [metadata.nonBlank, status?.rawValue, summary.pinned ? "Pinned" : nil]
            .compactMap { $0 }.joined(separator: ", ")

        Button(action: open) {
            label(title: title, metadata: metadata, status: status)
        }
        .buttonStyle(ListRowStyle(minimumHeight: 68))
        .accessibilityLabel(title)
        .accessibilityValue(value)
        .accessibilityIdentifier("session-row-\(summary.id)")
    }

    private func label(title: String, metadata: String, status: SessionStatus?) -> some View
    {
        let large = typeSize.isAccessibilitySize
        let layout = large ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                           : AnyLayout(HStackLayout(spacing: 12))

        return layout {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    Text(verbatim: title)
                        .font(.subheadline.weight(.medium))
                        .lineSpacing(2)
                        .foregroundStyle(Mono.text)
                        .lineLimit(large ? 2 : 1)
                    if summary.pinned {
                        Text("pinned")
                            .font(.caption2)
                            .foregroundStyle(Mono.textFaint)
                            .layoutPriority(1)
                    }
                }
                if !metadata.isEmpty {
                    Text(verbatim: metadata)
                        .font(.caption)
                        .foregroundStyle(Mono.textMuted)
                        .lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let status {
                status.indicator.layoutPriority(1)
            }
        }
    }
}
