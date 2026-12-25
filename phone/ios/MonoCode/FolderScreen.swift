import MonoCore
import SwiftUI

enum FolderPart: String, CaseIterable {
    case chats = "Chats"
    case changes = "Changes"
    case files = "Files"
}

struct PartPicker: View {
    let parts: [FolderPart]
    @Binding var picked: FolderPart

    var body: some View {
        HStack(spacing: 0) {
            ForEach(parts, id: \.self) { part in
                Button { picked = part } label: {
                    Text(verbatim: part.rawValue)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(part == picked ? Mono.text : Mono.textMuted)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .frame(maxWidth: .infinity, minHeight: 40)
                        .background(part == picked ? Mono.selected : .clear, in: .mono(Mono.radiusRow))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(part == picked ? .isSelected : [])
                .accessibilityIdentifier("part-\(part.rawValue.lowercased())")
            }
        }
        .padding(4)
        .background(Mono.surfaceRaised, in: .mono(Mono.radiusField))
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, 10)
        .background(Mono.background)
        .sensoryFeedback(.selection, trigger: picked)
    }
}

struct TerminalButton: View {
    @EnvironmentObject private var state: AppState
    let place: WorkPlace

    var body: some View {
        Button { state.open(.terminal(place)) } label: {
            Image(systemName: "terminal")
                .font(.system(size: 20, weight: .medium))
                .foregroundStyle(Mono.text)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(ChatButtonStyle())
        .accessibilityLabel("Terminal")
        .accessibilityIdentifier("open-terminal")
    }
}

/// The changes and files of the folder a chat works in, opened from that chat.
struct FolderScreen: View {
    @EnvironmentObject private var state: AppState
    @EnvironmentObject private var board: FeedState
    @Environment(\.scenePhase) private var phase
    let place: WorkPlace
    @StateObject private var changes: Held<ChangesModel, ChangesState>
    @StateObject private var files: Held<FilesModel, FilesState>
    @StateObject private var message = CommitMessage()
    @LocalState private var part: FolderPart

    init(place: WorkPlace, part: FolderPart, model: any PhoneModel)
    {
        self.place = place
        _part = LocalState(initialValue: part)
        _changes = StateObject(wrappedValue: Held(model.changes(machineId: place.machineId, projectId: place.projectId, cwd: place.cwd)))
        _files = StateObject(wrappedValue: Held(model.files(machineId: place.machineId, projectId: place.projectId, cwd: place.cwd)))
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                Section {
                    if part == .files {
                        FilesRows(files: files, machine: place.machine)
                    } else {
                        ChangesRows(changes: changes, machine: place.machine)
                    }
                } header: {
                    PartPicker(parts: [.changes, .files], picked: $part)
                }
            }
            .padding(.bottom, 24)
        }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .refreshable { [state] in
            await state.refresh()
            load()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Mono.background)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if part == .changes && place.rights.edit {
                ChangesDock(changes: changes, message: message)
            }
        }
        .sheet(isPresented: files.showsFile) { FileSheet(files: files) }
        .pageBar(title: place.name, subtitle: [place.machine, changes.value?.index?.branch].compactMap { $0 }.joined(separator: " · "),
                 depth: state.path.count) {
            if place.rights.terminal {
                TerminalButton(place: place)
            }
        }
        .modifier(CommitKeeper(changes: changes, message: message))
        .onAppear(perform: load)
        .onChange(of: part) { _, _ in load() }
        // An agent that starts or stops leaves other changes behind.
        .onChange(of: working) { _, _ in load() }
        .onChange(of: phase) { _, phase in
            if phase == .active { load() }
        }
    }

    private var working: Int32? {
        board.feed.projects.first { $0.machineId == place.machineId && $0.project.id == place.projectId }?.working
    }

    private func load()
    {
        changes.model?.load()
        if part == .files { files.model?.load() }
    }
}

extension Held where Model == FilesModel, Value == FilesState {
    var showsFile: Binding<Bool> {
        Binding { self.value?.file != nil } set: { shown in
            if !shown { self.model?.closeFile() }
        }
    }
}

/// Fades a list out behind what floats at the bottom.
struct FloorFade: View {
    var body: some View {
        LinearGradient(stops: [.init(color: Mono.background.opacity(0), location: 0),
                               .init(color: Mono.background.opacity(0.94), location: 0.5)],
                       startPoint: .top, endPoint: .bottom)
            .ignoresSafeArea()
            .allowsHitTesting(false)
    }
}
