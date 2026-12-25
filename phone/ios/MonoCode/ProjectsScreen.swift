import MonoCore
import SwiftUI

struct ProjectsScreen: View {
    @EnvironmentObject private var state: AppState
    @EnvironmentObject private var board: FeedState
    @Environment(\.dynamicTypeSize) private var typeSize
    @LocalState private var wanted: String?

    var body: some View {
        let all = board.feed.projects
        let machines = all.reduce(into: [String]()) { names, project in
            if !names.contains(project.machine) { names.append(project.machine) }
        }
        // The machine that was picked can leave while the phone looks at it.
        let machine = wanted.flatMap { machines.contains($0) ? $0 : nil }
        let shown = machine == nil ? all : all.filter { $0.machine == machine }
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                PageTitle(text: "Projects") {}
                if machines.count > 1 {
                    filter(machines, picked: machine)
                }
                let columns = Array(repeating: GridItem(.flexible(), spacing: 12), count: typeSize.isAccessibilitySize ? 1 : 2)
                LazyVGrid(columns: columns, spacing: 12) {
                    ForEach(shown, id: \.id) { project in
                        Button { state.open(project) } label: { ProjectCard(project: project) }
                            .buttonStyle(ChatButtonStyle())
                            .accessibilityIdentifier("project-\(project.project.id)")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                if all.isEmpty {
                    nothing
                }
            }
            .padding(.bottom, 12)
        }
        .scrollIndicators(.hidden)
        .refreshable { [state] in await state.refresh() }
        .accessibilityIdentifier("projects-list")
    }

    private func filter(_ machines: [String], picked: String?) -> some View
    {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                chip("All", on: picked == nil) { wanted = nil }
                ForEach(machines, id: \.self) { name in
                    chip(name, on: picked == name) { wanted = name }
                }
            }
            .padding(.horizontal, 16)
        }
        .scrollIndicators(.hidden)
    }

    private func chip(_ name: String, on: Bool, pick: @escaping () -> Void) -> some View
    {
        Button(action: pick) {
            Text(verbatim: name)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(on ? Mono.onPrimary : Mono.textMuted)
                .padding(.horizontal, 14)
                .frame(minHeight: 36)
                .background(on ? Mono.primary : Mono.surface, in: Capsule())
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(ChatButtonStyle())
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    @ViewBuilder private var nothing: some View {
        if board.feed.machines.contains(where: \.loaded) {
            VStack(spacing: 6) {
                Text("No projects yet")
                    .font(.title3.weight(.semibold))
                Text("Add one in MonoCode on your computer.")
                    .font(.subheadline)
                    .foregroundStyle(Mono.textMuted)
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 32)
            .padding(.top, 84)
        }
    }
}

extension FeedProject {
    var activity: String {
        if needsYou > 0 { return needsYou == 1 ? "1 needs you" : "\(needsYou) need you" }
        return working > 0 ? "\(working) working" : "Quiet"
    }
}

private struct ProjectCard: View {
    let project: FeedProject

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ProjectMascotView(cwd: project.project.cwd, size: 56)
                .padding(.bottom, 14)
            Text(verbatim: project.project.displayName)
                .font(.headline)
                .foregroundStyle(Mono.text)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            Text(verbatim: project.activity)
                .font(.footnote.weight(.medium))
                .foregroundStyle(project.needsYou > 0 ? Mono.needsYou : Mono.textMuted)
                .padding(.top, 2)
            Spacer(minLength: 10)
            MachineName(name: project.machine, on: !project.offline)
                .font(.footnote)
        }
        .padding(16)
        .frame(maxWidth: .infinity, minHeight: 176, alignment: .leading)
        .background(Mono.surface, in: .mono(Mono.radiusCard))
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(project.project.displayName)
        .accessibilityValue("\(project.activity), \(project.machine)\(project.offline ? ", off" : "")")
    }
}

private struct MachineName: View {
    let name: String
    let on: Bool

    var body: some View {
        HStack(spacing: 7) {
            Circle().fill(on ? Mono.success : Mono.textFaint).frame(width: 9, height: 9)
            Text(verbatim: name)
                .foregroundStyle(Mono.textMuted)
                .lineLimit(1)
        }
    }
}

struct ProjectScreen: View {
    @EnvironmentObject private var state: AppState
    @EnvironmentObject private var board: FeedState
    let opened: FeedProject

    private func isHere(_ chat: FeedChat) -> Bool
    {
        chat.machineId == opened.machineId && chat.row.projectId == opened.project.id
    }

    var body: some View {
        let feed = board.feed
        let project = feed.projects.first { $0.id == opened.id } ?? opened
        let chats = (feed.needsYou + feed.working + feed.earlier).filter(isHere)
        let known = Set(chats.map(\.row.id))
        // The feed only carries each machine's newest chats. Its older ones come from the project itself.
        let older = (state.sessions ?? []).filter { !known.contains($0.id) && !$0.archived }
        TimelineView(.periodic(from: .now, by: 60)) { timeline in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    header(project)
                    ForEach(chats, id: \.id) { chat in
                        FeedChatRow(chat: chat, now: timeline.date, showsProject: false) { state.open(chat) }
                    }
                    ForEach(older, id: \.id) { summary in
                        olderRow(summary, now: timeline.date)
                    }
                    if chats.isEmpty && older.isEmpty {
                        nothing(project)
                    }
                }
                .padding(.bottom, 96)
            }
        }
        .scrollIndicators(.hidden)
        .refreshable { [state] in await state.refresh() }
        .accessibilityIdentifier("project-chats")
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Mono.background)
        .overlay(alignment: .bottomTrailing) {
            NewChatButton { state.model.openNewChat(project: project) }
                .padding(.trailing, 16)
                .padding(.bottom, 4)
        }
        .pageBar(title: "")
    }

    private func header(_ project: FeedProject) -> some View
    {
        HStack(spacing: 16) {
            ProjectMascotView(cwd: project.project.cwd, size: 64)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: project.project.displayName)
                    .font(.title.bold())
                    .foregroundStyle(Mono.text)
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
                MachineName(name: project.machine, on: !project.offline)
                    .font(.subheadline)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 20)
        .padding(.top, 4)
        .padding(.bottom, 20)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(project.project.displayName)
        .accessibilityValue("\(project.machine)\(project.offline ? ", off" : "")")
        .accessibilityAddTraits(.isHeader)
    }

    private func olderRow(_ summary: SessionSummary, now: Date) -> some View
    {
        let mark: ChatMark = summary.needsInput ? .needsYou
            : summary.status == "running" ? .working : .agent(summary.harness)
        let line = summary.needsInput ? "Needs you" : summary.draft ? "Draft"
            : summary.status == "interrupted" ? "Stopped"
            : DisplayNames.modelName(model: state.model, projectId: summary.projectId,
                                     harness: summary.harness, modelId: summary.model)
        return Button { state.open(summary) } label: {
            ChatLine(title: DisplayNames.sessionTitle(summary.title, harness: summary.harness), line: line,
                     mark: mark, age: ChatAge.text(summary.updatedAt, now: now), finished: false, cwd: nil)
                .equatable()
        }
        .buttonStyle(ChatRowStyle())
        .accessibilityIdentifier("chat-row-\(summary.id)")
    }

    @ViewBuilder private func nothing(_ project: FeedProject) -> some View
    {
        if state.sessions == nil && !project.offline {
            ProgressView().tint(Mono.textMuted).frame(maxWidth: .infinity).padding(.top, 60)
        } else {
            Text(verbatim: state.sessions == nil
                ? "\(project.machine) can't be reached, so its chats here can't be loaded now."
                : "No chats here yet. Start one with the pencil button.")
                .font(.subheadline)
                .foregroundStyle(Mono.textMuted)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 40)
                .padding(.top, 60)
                .accessibilityIdentifier("project-empty")
        }
    }
}
