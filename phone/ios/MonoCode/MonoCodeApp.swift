import MonoCore
import SwiftUI

extension PairingConfirmation: @retroactive Identifiable {}

@main
struct MonoCodeApp: App {
    var body: some Scene {
        WindowGroup {
            ProjectsView()
        }
    }
}

@MainActor
private final class ViewState: ObservableObject {
    @Published private(set) var model: RealPhoneModel?
    @Published var screen: any Screen = ScreenPair.shared
    @Published var projects: [HostProject]?
    @Published var sessions: [SessionSummary]?
    @Published var hostName = ""
    @Published var notice: String?
    @Published var confirmation: PairingConfirmation?
    private var running = false

    func update(phase: ScenePhase, link: URL? = nil)
    {
        if phase == .background && running {
            model?.pause()
            running = false
        }
        guard phase == .active || link != nil, let phone = loadIfNeeded() else {
            return
        }
        if phase == .active && !running {
            running = true
            phone.resume()
        }
        if let link {
            phone.receive(link)
        }
    }

    private func loadIfNeeded() -> RealPhoneModel?
    {
        if let model {
            return model
        }
        guard let store = try? PairingStore() else {
            notice = "Couldn't read the pairing. Unlock this iPhone and try again."
            return nil
        }
        let root = URL.applicationSupportDirectory.appending(path: "host-cache", directoryHint: .isDirectory)
        let phone = RealPhoneModel(store: store, cacheRoot: root.path(percentEncoded: false))
        screen = phone.screen.value
        projects = phone.projects.value
        hostName = phone.host.value?.name ?? ""
        notice = phone.notice.value
        model = phone
        return phone
    }
}

private struct ProjectsView: View {
    @Environment(\.scenePhase) private var phase
    @StateObject private var state = ViewState()

    var body: some View {
        Group {
            if let model = state.model {
                content(model)
            } else if let notice = state.notice {
                Text(verbatim: notice)
                    .accessibilityIdentifier("notice")
            } else {
                Color.clear
            }
        }
        .onChange(of: phase, initial: true) { _, phase in state.update(phase: phase) }
        .onOpenURL { state.update(phase: phase, link: $0) }
    }

    private func content(_ model: RealPhoneModel) -> some View
    {
        VStack {
            if let notice = state.notice {
                Text(verbatim: notice)
                    .accessibilityIdentifier("notice")
            }
            switch onEnum(of: state.screen) {
            case .pair:
                Text("Not paired")
                    .accessibilityIdentifier("pair-needed")
            case .sessions:
                Button("Back") { _ = model.back() }
                List(state.sessions ?? [], id: \.id) { session in
                    Text(verbatim: session.title)
                }
                .accessibilityIdentifier("sessions-list")
            case .projects, .recall, .chat:
                List(state.projects ?? [], id: \.id) { project in
                    Button {
                        model.openProject(project: project)
                    } label: {
                        VStack(alignment: .leading) {
                            Text(verbatim: project.name)
                            Text(verbatim: project.machineLabel(hostName: state.hostName))
                                .foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityIdentifier("project-row-\(project.id)")
                }
                .accessibilityIdentifier("projects-list")
            }
        }
        .task { for await value in model.screen { state.screen = value } }
        .task { for await value in model.projects { state.projects = value } }
        .task { for await value in model.sessions { state.sessions = value } }
        .task { for await value in model.host { state.hostName = value?.name ?? "" } }
        .task { for await value in model.notice { state.notice = value } }
        .task { for await value in model.pairingConfirmation { state.confirmation = value } }
        .alert(item: $state.confirmation) { prompt in
            Alert(
                title: Text("Replace pairing?"),
                message: Text(verbatim: prompt.address),
                primaryButton: .default(Text("Connect")) { prompt.respond(KotlinBoolean(bool: true)) },
                secondaryButton: .cancel { prompt.respond(KotlinBoolean(bool: false)) }
            )
        }
    }
}
