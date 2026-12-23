import MonoCore
import os
import SwiftUI

enum Route: Hashable {
    case sessions(HostProject)
    case chat(ScreenChat)
    case recall
}

@MainActor
final class AppState: ObservableObject {
    let model: any PhoneModel
    @Published private(set) var screen: any Screen
    @Published private(set) var projects: [HostProject]?
    @Published private(set) var sessions: [SessionSummary]?
    @Published private(set) var chatTitle: String?
    @Published private(set) var hostName: String
    @Published private(set) var link: any MonoCore.Link
    @Published private(set) var pairingBusy: Bool
    @Published private(set) var newSession: NewSessionState?
    @Published private(set) var notice: String?
    @Published private(set) var confirmation: PhonePrompt?
    @Published private(set) var discardRecall: PhonePrompt?

    private var lastProject: HostProject?
    private var running = false
    private var collectors: [Task<Void, Never>] = []
    private static let signposter = OSSignposter(subsystem: "com.clupai.monocode.next", category: "Launch")
    private var launch: OSSignpostIntervalState?

    static func load() -> AppState?
    {
        let launch = signposter.beginInterval("Launch to first project row")
        #if DEBUG
        let arguments = ProcessInfo.processInfo.arguments
        // Maestro passes a bare key for Boolean arguments. Xcode uses a leading dash.
        if let index = arguments.firstIndex(where: { $0 == "demo" || $0 == "-demo" }),
           arguments.dropFirst(index + 1).first == "true" {
            let demo = FakePhoneModel(initialScreen: ScreenProjects.shared, initialLink: LinkOnline.shared)
            return AppState(model: demo, launch: launch)
        }
        #endif
        guard let store = try? PairingStore() else {
            return nil
        }
        let root = URL.applicationSupportDirectory.appending(path: "host-cache", directoryHint: .isDirectory)
        let phone = RealPhoneModel(store: store, cacheRoot: root.path(percentEncoded: false))
        return AppState(model: phone, launch: launch)
    }

    private init(model: any PhoneModel, launch: OSSignpostIntervalState)
    {
        self.model = model
        screen = model.screen.value
        projects = model.projects.value
        hostName = model.host.value?.name.nonBlank ?? "MonoCode"
        link = model.link.value
        pairingBusy = model.pairingBusy.value.boolValue
        notice = model.notice.value
        self.launch = screen is ScreenProjects ? launch : nil

        observe(model.screen) { $0.show($1) }
        observe(model.projects) { $0.projects = $1 }
        observe(model.host) { $0.hostName = $1?.name.nonBlank ?? "MonoCode" }
        observe(model.link) { $0.link = $1 }
        observe(model.sessions) { state, rows in
            // The list and screen flows can arrive in either order on a project change.
            if let rows, let current = model.screen.value as? ScreenSessions,
               current.project.id == state.lastProject?.id,
               rows.first.map({ $0.projectId == current.project.id }) ?? true {
                state.sessions = rows
            }
        }
        observe(model.pairingBusy) { $0.pairingBusy = $1.boolValue }
        observe(model.session) { state, session in
            guard let chat = model.screen.value as? ScreenChat, let session,
                  session.meta.id == chat.sessionId, session.projectId == chat.projectId else {
                return
            }
            let title = session.meta.title.nonBlank
            if title != state.chatTitle {
                state.chatTitle = title
            }
        }
        observe(model.newSession) { $0.newSession = $1 }
        observe(model.notice) { $0.notice = $1 }
        observe(model.pairingConfirmation) { $0.confirmation = $1.map(PhonePrompt.init(replacing:)) }
        observe(model.discardRecall) { $0.discardRecall = $1.map(PhonePrompt.init(discarding:)) }
    }

    deinit {
        for task in collectors {
            task.cancel()
        }
    }

    private func observe<F: SkieSwiftFlowProtocol>(_ flow: F, _ receive: @escaping (AppState, F.Element) -> Void)
        where F.Failure == Never
    {
        collectors.append(Task { [weak self] in
            for await value in flow {
                guard let self else {
                    return
                }
                receive(self, value)
            }
        })
    }

    func firstProjectAppeared()
    {
        if let launch {
            Self.signposter.endInterval("Launch to first project row", launch)
            self.launch = nil
        }
    }

    func update(phase: ScenePhase)
    {
        guard let phone = model as? RealPhoneModel else {
            return
        }
        if phase == .active && !running {
            running = true
            phone.resume()
        } else if phase == .background && running {
            running = false
            phone.pause()
        }
    }

    private func show(_ next: any Screen)
    {
        if let list = next as? ScreenSessions {
            // Preserve the middle path entry and its rows while returning from chat.
            if !(screen is ScreenChat && lastProject?.id == list.project.id) {
                lastProject = list.project
                sessions = model.sessions.value
            } else if let rows = model.sessions.value {
                sessions = rows
            }
        } else if let chat = next as? ScreenChat {
            let session = model.session.value
            chatTitle = session?.meta.id == chat.sessionId ? session?.meta.title.nonBlank : nil
        } else if next is ScreenPair {
            sessions = nil
            lastProject = nil
            chatTitle = nil
        }
        screen = next
    }

    var path: [Route] {
        switch onEnum(of: screen) {
        case .pair, .projects:
            return []
        case .recall:
            return [.recall]
        case .sessions(let list):
            return [.sessions(lastProject ?? list.project)]
        case .chat(let chat):
            guard let project = lastProject ?? projects?.first(where: { $0.id == chat.projectId }) else {
                return []
            }
            return [.sessions(project), .chat(chat)]
        }
    }

    func refresh() async
    {
        model.refresh()
        let deadline = ContinuousClock.now + .seconds(5)
        while model.link.value is LinkConnecting && !Task.isCancelled && ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(100))
        }
    }
}
