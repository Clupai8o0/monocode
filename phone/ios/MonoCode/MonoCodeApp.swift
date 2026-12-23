import MonoCore
import SwiftUI

@main
struct MonoCodeApp: App {
    var body: some Scene {
        WindowGroup {
            ProjectsView()
        }
    }
}

private struct ProjectsView: View {
    @StateObject private var model = ProjectsModel()

    var body: some View {
        Group {
            if case .unpaired = model.screen {
                Text("Not paired")
                    .accessibilityIdentifier("pair-needed")
            } else {
                List {
                    switch model.screen {
                    case .unpaired:
                        EmptyView()
                    case .loading:
                        ProgressView("Loading projects")
                    case .error(let message):
                        Text(message)
                            .accessibilityIdentifier("projects-error")
                    case .projects(let projects):
                        ForEach(projects, id: \.id) { project in
                            VStack(alignment: .leading) {
                                Text(project.name)
                                Text(project.machine?.name ?? model.hostName)
                                    .foregroundStyle(.secondary)
                            }
                            .accessibilityElement(children: .combine)
                            .accessibilityIdentifier("project-row-\(project.id)")
                        }
                    }
                }
                .accessibilityIdentifier("projects-list")
                .refreshable { await model.load() }
            }
        }
        .task {
            if model.request == nil {
                await model.load()
            }
        }
        .onOpenURL(perform: model.receive)
        .alert(item: $model.confirmation) { link in
            Alert(
                title: Text("Replace pairing?"),
                message: Text(verbatim: link.address),
                primaryButton: .default(Text("Connect")) { model.connect(link) },
                secondaryButton: .cancel()
            )
        }
    }
}

@MainActor
private final class ProjectsModel: ObservableObject {
    enum Screen {
        case unpaired
        case loading
        case projects([HostProject])
        case error(String)
    }

    @Published private(set) var screen = Screen.unpaired
    private var client: HostClient?
    private(set) var hostName = ""
    @Published var confirmation: PairingLink?
    private var latestLink: UUID?
    private(set) var request: UUID?

    func receive(_ url: URL)
    {
        guard let link = PairingLink(url) else {
            return
        }
        latestLink = link.id
        if PairingStore.hasPairing {
            confirmation = link
        } else {
            connect(link)
        }
    }

    func connect(_ link: PairingLink)
    {
        Task {
            guard latestLink == link.id else { return }
            latestLink = nil
            await load(candidate: Pairing(baseUrl: link.baseURL, token: link.token, name: link.name))
        }
    }

    func load(candidate: Pairing? = nil) async
    {
        if candidate == nil, case .loading = screen {
            return
        }
        let id = UUID()
        request = id
        screen = .loading
        do {
            let host: HostClient
            if let candidate {
                host = HostClient(pairing: candidate)
            } else if let client {
                host = client
            } else if let stored = try PairingStore.load() {
                host = HostClient(pairing: stored)
            } else {
                screen = .unpaired
                return
            }
            if host !== client {
                let description = try await host.describe()
                guard request == id else { return }
                if let candidate {
                    try PairingStore.save(candidate)
                }
                client = host
                hostName = description.name
            }
            let projects = try await host.projects()
            guard request == id else { return }
            screen = .projects(projects)
        } catch {
            guard request == id else { return }
            if error is PairingStore.StoreError {
                screen = .error("Could not access the saved pairing. Pair again.")
            } else {
                screen = .error("Could not load projects. Check the host or pair again.")
            }
        }
    }
}
