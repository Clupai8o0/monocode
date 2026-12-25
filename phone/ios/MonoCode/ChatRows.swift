import MonoCore
import SwiftUI

extension FeedChat {
    var title: String { DisplayNames.sessionTitle(row.title, harness: row.harness) }

    /// "monocode · Mac"
    var place: String {
        [project?.displayName, machine.nonBlank].compactMap { $0 }.joined(separator: " · ")
    }
}

extension HostProject {
    var displayName: String { name.nonBlank ?? cwd }
}

enum ChatAge {
    static func text(_ updatedAt: Int64, now: Date) -> String?
    {
        guard updatedAt > 0 else { return nil }
        let date = Date(timeIntervalSince1970: Double(updatedAt) / 1_000)
        let minutes = Int(max(0, now.timeIntervalSince(date)) / 60)
        switch minutes {
        case 0: return "now"
        case 1..<60: return "\(minutes)m"
        case 60..<1_440: return "\(minutes / 60)h"
        case 1_440..<8_640: return date.formatted(.dateTime.weekday(.abbreviated))
        default: return date.formatted(.dateTime.day().month(.abbreviated))
        }
    }
}

nonisolated enum ChatMark: Equatable {
    case needsYou
    case working
    case agent(String)
}

/// Takes plain values only, so a row whose chat didn't change isn't drawn again when the list does.
struct ChatLine: View, Equatable {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    let line: String
    let mark: ChatMark
    let age: String?
    let finished: Bool
    /// The project's folder, where the row has to say which project it is.
    let cwd: String?

    nonisolated static func ==(a: Self, b: Self) -> Bool
    {
        a.title == b.title && a.line == b.line && a.mark == b.mark && a.age == b.age
            && a.finished == b.finished && a.cwd == b.cwd
    }

    var body: some View {
        HStack(alignment: .center, spacing: cwd == nil ? 12 : 14) {
            if let cwd {
                ProjectMascotView(cwd: cwd, size: 48)
                    .overlay(alignment: .bottomTrailing) {
                        icon(13)
                            .frame(width: 23, height: 23)
                            .background(Mono.surfaceRaised, in: Circle())
                            .padding(2.5)
                            .background(Mono.background, in: Circle())
                            .offset(x: 7, y: 7)
                    }
            } else {
                icon(18).frame(width: 32)
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 10) {
                    Text(verbatim: title)
                        .font(.headline)
                        .foregroundStyle(Mono.text)
                    Spacer(minLength: 0)
                    if let age {
                        Text(verbatim: age)
                            .font(.footnote.monospacedDigit())
                            .foregroundStyle(Mono.textFaint)
                            .fixedSize()
                    }
                    if finished {
                        Circle().fill(Mono.accent).frame(width: 9, height: 9)
                    }
                }
                Text(verbatim: line)
                    .font(.subheadline)
                    .foregroundStyle(mark == .needsYou ? Mono.needsYou : Mono.textMuted)
            }
            .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue([state, line, age, finished ? "New" : nil].compactMap { $0 }.joined(separator: ", "))
    }

    private var state: String? {
        switch mark {
        case .needsYou: "Needs you"
        case .working: "Working"
        case .agent: nil
        }
    }

    @ViewBuilder private func icon(_ size: CGFloat) -> some View
    {
        switch mark {
        case .needsYou:
            Image(systemName: "exclamationmark.shield")
                .font(.system(size: size + 2, weight: .medium))
                .foregroundStyle(Mono.needsYou)
        case .working:
            Spinner(size: 13)
        case .agent(let harness):
            HarnessIcon(harness: harness, size: size)
        }
    }
}

struct FeedChatRow: View {
    let chat: FeedChat
    let now: Date
    /// On a project's own page the project goes without saying.
    let showsProject: Bool
    let open: () -> Void

    var body: some View {
        let row = chat.row
        let mark: ChatMark = row.needsInput ? .needsYou : chat.working ? .working : .agent(row.harness)
        Button(action: open) {
            ChatLine(title: chat.title, line: line, mark: mark,
                     // A chat that works was always changed just now.
                     age: chat.working && !row.needsInput ? nil : ChatAge.text(row.updatedAt, now: now),
                     finished: chat.finished, cwd: showsProject ? chat.project?.cwd ?? "" : nil)
                .equatable()
        }
        .buttonStyle(ChatRowStyle())
        .accessibilityIdentifier("chat-row-\(row.id)")
    }

    /// In place of what a chat did last, when its machine went off in the middle of it.
    static func away(_ machine: String) -> String
    {
        "\(machine) can't be reached"
    }

    var line: String {
        let row = chat.row
        if row.needsInput {
            return row.request.flatMap { $0.question?.prompt.nonBlank ?? $0.title.nonBlank } ?? "Needs you"
        }
        if row.running && chat.offline { return Self.away(chat.machine) }
        if let line = row.line.nonBlank { return line }
        if row.draft { return "Draft" }
        if row.status == "interrupted" { return "Stopped" }
        return showsProject ? chat.place : DisplayNames.agent(row.harness)
    }
}

struct ChatRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View
    {
        configuration.label
            .padding(.horizontal, 20)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 68, alignment: .leading)
            .contentShape(Rectangle())
            .background(configuration.isPressed ? Mono.fill : .clear)
    }
}
