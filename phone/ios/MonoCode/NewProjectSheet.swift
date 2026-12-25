import MonoCore
import SwiftUI

/// Puts a project on one of the machines this phone may fully control.
struct NewProjectSheet: View {
    @EnvironmentObject private var state: AppState
    @EnvironmentObject private var board: FeedState
    @LocalState private var picked: String?
    // Kept here, so a pasted link stays when another machine is picked.
    @LocalState private var wanted = ""

    var body: some View {
        let machines = board.feed.machines.filter(\.full)
        let machine = machines.first { $0.id == picked } ?? machines.first { $0.link is LinkOnline } ?? machines.first
        VStack(spacing: 0) {
            ZStack {
                Text("New project")
                    .font(.headline)
                    .foregroundStyle(Mono.text)
                    .accessibilityAddTraits(.isHeader)
                HStack {
                    CloseButton { state.addingProject = false }
                    Spacer()
                }
            }
            .padding(.horizontal, 14)
            .padding(.top, 14)
            .padding(.bottom, 8)
            if let machine {
                NewProjectPage(machine: machine, machines: machines, wanted: $wanted, model: state.model) { picked = $0 }
                    .id(machine.id)
            } else {
                PageNote(text: "This phone may not add projects. Turn on full control for it in MonoCode on your computer.")
                Spacer(minLength: 0)
            }
        }
        .tint(Mono.accent)
        .presentationBackground(Mono.surface)
        .presentationDetents([.large])
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("new-project-sheet")
        // The machine it stands on now is the one that stays, also when another one comes back.
        .onChange(of: machine?.id, initial: true) { _, id in picked = id }
    }
}

private struct NewProjectPage: View {
    @EnvironmentObject private var state: AppState
    let machine: FeedMachine
    let machines: [FeedMachine]
    let pick: (String) -> Void
    @StateObject private var project: Held<NewProjectModel, NewProjectState>
    @Binding private var wanted: String
    @LocalState private var naming = false
    @LocalState private var name = ""

    init(machine: FeedMachine, machines: [FeedMachine], wanted: Binding<String>, model: any PhoneModel,
         pick: @escaping (String) -> Void)
    {
        self.machine = machine
        self.machines = machines
        self.pick = pick
        _wanted = wanted
        _project = StateObject(wrappedValue: Held(model.doNewProject(machineId: machine.id)))
    }

    var body: some View {
        Group {
            if let model = project.model, let now = project.value {
                if let folder = now.folder {
                    browser(folder, now, model)
                } else {
                    start(now, model)
                }
            } else {
                PageNote(text: "\(machine.name) is no longer on this phone.")
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .onAppear { project.model?.load() }
        .onChange(of: project.value?.made) { _, made in
            if let made { state.added(made) }
        }
        .onChange(of: project.value?.error) { _, error in
            if let error { AccessibilityNotification.Announcement(error).post() }
        }
        .alert("New empty project", isPresented: $naming) {
            TextField("Name", text: $name)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Create") {
                if name.nonBlank != nil { project.model?.create(name: name) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            if let folder = project.value?.sources?.folder {
                Text(verbatim: "Makes a new folder in \(folder.fromHome) on \(machine.name).")
            }
        }
    }

    // MARK: - Where it comes from

    private func start(_ now: NewProjectState, _ model: NewProjectModel) -> some View
    {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if machines.count > 1 {
                    Menu {
                        ForEach(machines, id: \.id) { option in
                            Button { pick(option.id) } label: {
                                if option.id == machine.id {
                                    Label(option.name, systemImage: "checkmark")
                                } else {
                                    Text(verbatim: option.name)
                                }
                            }
                        }
                    } label: {
                        Chip(title: machine.name) { Image(systemName: "desktopcomputer") }
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 12)
                    .disabled(now.busy)
                    .accessibilityLabel("Machine: \(machine.name)")
                    .accessibilityIdentifier("new-project-machine")
                }
                field
                asked(now)
                ForEach(now.copies, id: \.id) { copy in row(copy, model) }
                if let sources = now.sources {
                    choices(sources, now, model)
                } else if let text = now.problem {
                    PageNote(text: text, again: model.load)
                } else {
                    PageSpinner()
                }
            }
            .padding(.bottom, 24)
        }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
    }

    private var field: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(Mono.textFaint)
            TextField("", text: $wanted, prompt: Text("Search GitHub, or paste a link").foregroundStyle(Mono.textMuted))
                .font(.body)
                .foregroundStyle(Mono.text)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .submitLabel(.done)
                .accessibilityLabel("Search GitHub, or paste a link")
                .accessibilityIdentifier("new-project-search")
            if !wanted.isEmpty {
                Button { wanted = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 17))
                        .foregroundStyle(Mono.textFaint)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .padding(.trailing, -12)
                .accessibilityLabel("Clear")
            }
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 50)
        .background(Mono.surfaceRaised, in: .mono(Mono.radiusField))
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
    }

    @ViewBuilder private func choices(_ sources: ProjectSources, _ now: NewProjectState, _ model: NewProjectModel) -> some View
    {
        let search = wanted.trimmingCharacters(in: .whitespacesAndNewlines)
        let found = search.isEmpty ? sources.repos : sources.repos.filter {
            $0.name.localizedCaseInsensitiveContains(search) || $0.description_?.localizedCaseInsensitiveContains(search) == true
        }
        if search.isEmpty {
            choice("Open a folder on \(machine.name)", symbol: "folder", id: "open-folder") { model.browse(path: nil) }
                .disabled(now.busy)
            choice("New empty project", symbol: "plus", id: "new-empty") {
                // After an error the person corrects it, and doesn't write it again.
                if now.error == nil { name = "" }
                naming = true
            }
            .disabled(now.busy)
        } else if NewProjectLink.fits(search), !found.contains(where: { $0.name.caseInsensitiveCompare(search) == .orderedSame }) {
            choice("Copy \(search)", symbol: "arrow.down.circle", id: "copy-link") { model.doCopy(from: search) }
                .disabled(now.busy)
        }
        if let text = github(sources) {
            note(text)
        } else if !found.isEmpty {
            SectionTitle(text: "Your GitHub")
            note("Tap one to copy it into \(sources.folder.fromHome) on \(machine.name).")
        } else if !search.isEmpty && !NewProjectLink.fits(search) {
            note("None of your repositories is called that. A link or owner/name works for any other one.")
        }
        ForEach(found, id: \.name) { repo in
            Button { model.doCopy(from: repo.name) } label: { RepoRow(repo: repo) }
                .buttonStyle(ChatRowStyle())
                .disabled(now.busy)
                .accessibilityIdentifier("repo-\(repo.name)")
        }
    }

    private func github(_ sources: ProjectSources) -> String?
    {
        switch sources.github {
        case "ready": nil
        case "signedOut": "\(machine.name) isn't signed in to GitHub, so your repositories can't be listed. A link still works. "
            + "To sign in, run gh auth login in a terminal there."
        case "missing": "\(machine.name) doesn't have GitHub's gh tool, so your repositories can't be listed. A link still works."
        default: "Your repositories can't be listed right now. A link still works."
        }
    }

    private func choice(_ title: String, symbol: String, id: String, pick: @escaping () -> Void) -> some View
    {
        Button(action: pick) {
            HStack(spacing: 14) {
                RoundIcon(symbol: symbol, size: 40)
                Text(verbatim: title)
                    .font(.headline)
                    .foregroundStyle(Mono.text)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
        }
        .buttonStyle(ChatRowStyle())
        .accessibilityIdentifier(id)
    }

    private func note(_ text: String) -> some View
    {
        Text(verbatim: text)
            .font(.footnote)
            .foregroundStyle(Mono.textMuted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 20)
            .padding(.vertical, 6)
    }

    @ViewBuilder private func asked(_ now: NewProjectState) -> some View
    {
        if let error = now.error {
            Text(verbatim: error)
                .font(.subheadline)
                .foregroundStyle(Mono.error)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 20)
                .padding(.vertical, 8)
                .accessibilityIdentifier("new-project-error")
        } else if now.busy {
            SlowAnswer(machine: machine.name)
        }
    }

    private func row(_ copy: ProjectCopy, _ model: NewProjectModel) -> some View
    {
        let line = copy.running ? copy.percent.map { "Copying, \($0.intValue)%" } ?? "Copying"
            : copy.error ?? "It couldn't be copied."
        return HStack(spacing: 14) {
            Group {
                if copy.running {
                    Spinner(size: 20)
                } else {
                    Image(systemName: "exclamationmark.triangle")
                        .font(.system(size: 18, weight: .medium))
                        .foregroundStyle(Mono.error)
                }
            }
            .frame(width: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: copy.name)
                    .font(.headline)
                    .foregroundStyle(Mono.text)
                    .lineLimit(1)
                Text(verbatim: line)
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(copy.running ? Mono.textMuted : Mono.error)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 0)
            if copy.running {
                Button { model.stop(id: copy.id) } label: {
                    Text("Stop")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Mono.text)
                        .padding(.horizontal, 16)
                        .frame(minHeight: 40)
                        .background(Mono.surfaceRaised, in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(ChatButtonStyle())
                .accessibilityLabel("Stop copying \(copy.name)")
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 8)
        .frame(minHeight: 64)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("copy-\(copy.name)")
    }

    // MARK: - A folder that is there already

    private func browser(_ folder: MachineFolder, _ now: NewProjectState, _ model: NewProjectModel) -> some View
    {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                Button {
                    if let parent = folder.parent { model.browse(path: parent) } else { model.closeFolder() }
                } label: {
                    HStack(spacing: 14) {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 15, weight: .semibold))
                            .frame(width: 26)
                        Text(verbatim: folder.path.fromHome)
                            .font(.subheadline.weight(.semibold))
                            .lineLimit(2)
                            .truncationMode(.head)
                            .multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(Mono.textMuted)
                    .frame(minHeight: 48)
                    .padding(.horizontal, 20)
                    .contentShape(Rectangle())
                }
                .buttonStyle(ChatButtonStyle())
                .accessibilityLabel("Back from \(folder.path)")
                .accessibilityIdentifier("browse-up")
                asked(now)
                if folder.entries.isEmpty {
                    PageNote(text: "There are no folders in here.")
                }
                ForEach(folder.entries, id: \.path) { entry in
                    Button { model.browse(path: entry.path) } label: {
                        HStack(spacing: 14) {
                            Image(systemName: "folder.fill")
                                .font(.system(size: 17))
                                .foregroundStyle(Mono.accent)
                                .frame(width: 26)
                            Text(verbatim: entry.name)
                                .font(.body)
                                .foregroundStyle(Mono.text)
                                .lineLimit(2)
                                .multilineTextAlignment(.leading)
                            Spacer(minLength: 0)
                            Image(systemName: "chevron.right")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Mono.textFaint)
                        }
                        .padding(.horizontal, 20)
                        .frame(minHeight: 48)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(ChatButtonStyle())
                    .accessibilityIdentifier("browse-\(entry.name)")
                }
            }
            .padding(.bottom, 16)
        }
        // Each folder starts at its top.
        .id(folder.path)
        .scrollIndicators(.hidden)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            HStack(spacing: 10) {
                CardButton(title: "Cancel", action: model.closeFolder)
                CardButton(title: "Open this folder", main: true) { model.open(path: folder.path) }
                    .accessibilityIdentifier("open-this-folder")
            }
            .disabled(now.busy)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Mono.surface)
        }
    }
}

/// Says that the machine takes its time, once it does.
private struct SlowAnswer: View {
    let machine: String
    @LocalState private var slow = false

    var body: some View {
        HStack(spacing: 10) {
            if slow {
                Spinner(size: 16)
                Text(verbatim: "Waiting for \(machine)")
                    .font(.subheadline)
                    .foregroundStyle(Mono.textMuted)
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, slow ? 8 : 0)
        .accessibilityElement(children: .combine)
        .task {
            try? await Task.sleep(for: .seconds(1))
            slow = !Task.isCancelled
        }
    }
}

private extension String {
    /// "/Users/sam/projects" is "~/projects" to the person.
    var fromHome: String {
        replacing(/^\/(Users|home)\/[^\/]+/, with: "~")
    }
}

enum NewProjectLink {
    /// A link, or the "owner/name" of a repository on GitHub.
    static func fits(_ text: String) -> Bool
    {
        guard !text.contains(where: \.isWhitespace) else { return false }
        if text.hasPrefix("https://") || text.hasPrefix("ssh://") || text.hasPrefix("git@") { return text.count > 10 }
        let parts = text.split(separator: "/", omittingEmptySubsequences: false)
        return parts.count == 2 && parts.allSatisfy { !$0.isEmpty }
    }
}

private struct RepoRow: View {
    let repo: SourceRepo

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text(verbatim: repo.name)
                    .font(.headline)
                    .foregroundStyle(Mono.text)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                if repo.private {
                    Image(systemName: "lock.fill")
                        .font(.system(size: 11))
                        .foregroundStyle(Mono.textFaint)
                        .accessibilityLabel("Private")
                }
            }
            if let text = repo.description_?.nonBlank {
                Text(verbatim: text)
                    .font(.footnote)
                    .foregroundStyle(Mono.textMuted)
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
