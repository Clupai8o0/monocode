import MonoCore
import SwiftUI
import UIKit

enum Route: Hashable {
    case project(FeedProject)
    case chat(ScreenChat)
    case machines
    case recall
    case courses
    case folder(WorkPlace, FolderPart)
    case terminal(WorkPlace)
}

enum HomeTab: CaseIterable {
    case chats
    case projects
    case more
}

/// Apart from AppState, because it changes every second while agents work and an open chat doesn't show it.
@MainActor
final class FeedState: ObservableObject {
    @Published fileprivate(set) var feed: Feed

    init(_ feed: Feed)
    {
        self.feed = feed
    }
}

@MainActor
final class AppState: ObservableObject {
    let model: any PhoneModel
    let board: FeedState
    let projectImages = ProjectImages()
    @Published private(set) var screen: any Screen
    @Published private(set) var projects: [HostProject]?
    @Published private(set) var sessions: [SessionSummary]?
    @Published private(set) var hostName: String
    @Published private(set) var machines: [PhoneMachine]
    /// The sheet that connects one more machine is up.
    @Published var addingMachine = false
    /// The sheet that adds a project is up.
    @Published var addingProject = false
    /// A file's text covers the page.
    @Published var reading = false
    /// Every project on this phone, with what it may do there.
    @Published private(set) var places: [WorkPlace]
    @Published private(set) var link: any MonoCore.Link
    @Published private(set) var pairingBusy: Bool
    @Published private(set) var newSession: NewSessionState?
    @Published private(set) var recall: RecallState
    @Published private(set) var tab = HomeTab.chats
    /// Pages the model doesn't know of, on top of the one it shows.
    @Published private(set) var extra: [Route] = []
    private var sheetVisible = false
    @Published private(set) var notice: String?
    @Published private(set) var confirmation: PhonePrompt? {
        didSet { oldValue?.answer(false) }
    }
    @Published private(set) var discardRecall: PhonePrompt? {
        didSet { oldValue?.answer(false) }
    }

    /// The project page that is open, also while a chat covers it.
    private(set) var project: FeedProject?
    private var chatFromProject = false
    private var newProject: FeedProject?
    private var poppingFrom: Int?
    private var visibleDepth = 0
    private var running = false
    private var collectors: [Task<Void, Never>] = []
    private var launch: Speed?
    private(set) var chatTap: Speed?

    static func load() -> AppState?
    {
        let launch = Speed("launch")
        #if DEBUG || SPEED_LOG
        let arguments = ProcessInfo.processInfo.arguments
        // Maestro passes a bare key for Boolean arguments. Xcode uses a leading dash.
        func enabled(_ key: String) -> Bool
        {
            guard let index = arguments.firstIndex(where: { $0 == key || $0 == "-" + key }) else {
                return false
            }
            return arguments.dropFirst(index + 1).first == "true"
        }
        if enabled("demo") {
            let demo = FakePhoneModel(initialScreen: ScreenChats.shared, initialLink: LinkOnline.shared)
            if enabled("bigchat") {
                demo.enableBigChat()
            }
            return AppState(model: demo, launch: launch)
        }
        #endif
        guard let store = try? PairingStore() else {
            launch.finish(drawn: false)
            return nil
        }
        let root = URL.applicationSupportDirectory.appending(path: "host-cache", directoryHint: .isDirectory)
        RelayCryptoIosKt.useAppleSeal(seal: PhoneSeal())
        let phone = RealPhoneModel(store: store, cacheRoot: root.path(percentEncoded: false),
                                   phoneName: UIDevice.current.name, chatsFirst: true)
        return AppState(model: phone, launch: launch)
    }

    init(model: any PhoneModel, launch: Speed)
    {
        self.model = model
        board = FeedState(model.feed.value)
        screen = model.screen.value
        projects = model.projects.value
        hostName = model.host.value?.name.nonBlank ?? "MonoCode"
        machines = model.machines.value
        places = model.feed.value.projects.map(WorkPlace.init)
        link = model.link.value
        pairingBusy = model.pairingBusy.value.boolValue
        recall = model.recall.value
        notice = model.notice.value
        self.launch = screen is ScreenChats ? launch : nil
        if self.launch == nil { launch.finish(drawn: false) }
        if screen is ScreenProjects { tab = .projects }
        if let list = screen as? ScreenSessions { project = known(list.project) }

        observe(model.screen) { $0.show($1) }
        collectors.append(Task { [projectImages] in
            for await icons in model.icons {
                await projectImages.update(icons)
            }
        })
        observe(model.feed) { state, feed in
            state.board.feed = feed
            let places = feed.projects.map(WorkPlace.init)
            if state.places != places { state.places = places }
        }
        observe(model.projects) { $0.projects = $1 }
        observe(model.host) { $0.hostName = $1?.name.nonBlank ?? "MonoCode" }
        observe(model.machines) { $0.machines = $1 }
        observe(model.link) { $0.link = $1 }
        observe(model.sessions) { state, rows in
            // The list and screen flows can arrive in either order on a project change.
            if let rows, let current = model.screen.value as? ScreenSessions,
               current.project.id == state.project?.project.id,
               rows.first.map({ $0.projectId == current.project.id }) ?? true {
                state.sessions = rows
            }
        }
        observe(model.pairingBusy) { $0.pairingBusy = $1.boolValue }
        observe(model.newSession) { $0.newSession = $1 }
        observe(model.recall) { $0.recall = $1 }
        observe(model.notice) { $0.notice = $1 }
        observe(model.pairingConfirmation) { $0.confirmation = $1.map(PhonePrompt.init(connecting:)) }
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

    func firstChatAppeared()
    {
        if let launch {
            launch.afterFrame()
            self.launch = nil
            #if DEBUG || SPEED_LOG
            SpeedProbe.open(self)
            #endif
        }
    }

    func open(_ chat: FeedChat)
    {
        openChat { model.openChat(chat: chat) }
    }

    func open(_ summary: SessionSummary)
    {
        openChat { model.openSession(summary: summary) }
    }

    private func openChat(_ open: () -> Void)
    {
        guard !(model.screen.value is ScreenChat), poppingFrom == nil else { return }
        chatTap = Speed("chat")
        let call = Speed("openSession")
        open()
        call.finish()
    }

    func open(_ project: FeedProject)
    {
        guard model.screen.value is ScreenProjects, poppingFrom == nil else { return }
        self.project = project
        model.openProject(project: project)
    }

    func select(_ tab: HomeTab)
    {
        self.tab = tab
        switch tab {
        case .chats: model.openTab(tab: ScreenChats.shared)
        case .projects: model.openTab(tab: ScreenProjects.shared)
        case .more: break
        }
    }

    func openMachines()
    {
        guard path.isEmpty else { return }
        open(.machines)
    }

    func open(_ page: Route)
    {
        guard poppingFrom == nil, path == path(for: model.screen.value), path.last != page else { return }
        extra.append(page)
    }

    /// The sheet has to be gone before its project can open.
    func added(_ project: FeedProject)
    {
        newProject = project
        addingProject = false
    }

    func openAdded()
    {
        guard let project = newProject else { return }
        newProject = nil
        open(project)
    }

    func remove(machine id: String)
    {
        model.openMachine(id: id)
        if model.machines.value.first(where: { $0.current })?.id == id {
            model.unpair()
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
            BackgroundPause().start(phone)
        }
    }

    private func show(_ next: any Screen)
    {
        // The model closes the sheet and starts a chat together. Let UIKit finish
        // dismissal before asking the same navigation controller to push.
        if next is ScreenChat && sheetVisible { return }
        let before = page(for: screen)
        if !(next is ScreenChat), screen is ScreenChat {
            chatTap?.finish(drawn: false)
            chatTap = nil
        }
        switch onEnum(of: next) {
        case .sessions(let list):
            if let rows = model.sessions.value {
                sessions = rows
            } else if !(screen is ScreenChat && project?.project.id == list.project.id) {
                // Coming back from a chat keeps the rows that were there.
                sessions = nil
            }
            if project?.project.id != list.project.id { project = known(list.project) }
        case .chat(let chat):
            if !(screen is ScreenChat) {
                chatFromProject = screen is ScreenSessions && project?.project.id == chat.projectId
            }
        case .chats, .projects:
            if tab != .more { tab = next is ScreenChats ? .chats : .projects }
        case .pair:
            poppingFrom = nil
            sessions = nil
            project = nil
            extra = []
            addingProject = false
            tab = .chats
        case .recall:
            break
        }
        screen = next
        if !extra.isEmpty && page(for: next) != before { extra = [] }
        finishPop()
    }

    private func known(_ project: HostProject) -> FeedProject
    {
        let machine = model.machines.value.first { $0.current }
        return model.feed.value.projects.first { $0.project.id == project.id && $0.machineId == machine?.id }
            ?? FeedProject(machineId: machine?.id ?? "", machine: machine?.name ?? hostName, project: project,
                           offline: false, needsYou: 0, working: 0,
                           rights: ProjectRights(files: false, edit: false, terminal: false))
    }

    var path: [Route] {
        path(for: screen)
    }

    var chatDepth: Int { chatFromProject && project != nil ? 2 : 1 }

    private func path(for screen: any Screen) -> [Route]
    {
        page(for: screen) + extra
    }

    private func page(for screen: any Screen) -> [Route]
    {
        switch onEnum(of: screen) {
        case .pair, .chats, .projects:
            return []
        case .recall:
            return [.recall]
        case .sessions(let list):
            return [.project(project ?? known(list.project))]
        case .chat(let chat):
            guard chatFromProject, let project else {
                return [.chat(chat)]
            }
            return [.project(project), .chat(chat)]
        }
    }

    func back(from depth: Int)
    {
        guard poppingFrom == nil, depth == path.count, path == path(for: model.screen.value) else {
            return
        }
        poppingFrom = depth
        if !extra.isEmpty {
            extra.removeLast()
            finishPop()
            return
        }
        if !model.back() || path(for: model.screen.value).count >= depth {
            poppingFrom = nil
        } else {
            finishPop()
        }
    }

    func openCourses()
    {
        guard model.screen.value is ScreenRecall else { return }
        open(.courses)
    }

    func sheetAppeared()
    {
        sheetVisible = true
    }

    func closeSheet()
    {
        guard let sheet = model.newSession.value, !sheet.starting else { return }
        model.closeNewSession()
    }

    func sheetDismissed()
    {
        sheetVisible = false
        if !(screen is ScreenChat), let chat = model.screen.value as? ScreenChat {
            show(chat)
        }
    }

    func appeared(depth: Int)
    {
        visibleDepth = depth
        finishPop()
    }

    // In a swipe, UIKit can finish before NavigationStack writes the shorter path.
    private func finishPop()
    {
        if let poppingFrom, visibleDepth < poppingFrom, visibleDepth == path.count,
           path == path(for: model.screen.value) {
            self.poppingFrom = nil
        }
    }

    func refresh() async
    {
        model.refresh()
        let deadline = ContinuousClock.now + .seconds(5)
        while connecting && !Task.isCancelled && ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(100))
        }
    }

    private var connecting: Bool {
        switch onEnum(of: model.screen.value) {
        case .chats, .projects, .sessions: model.feed.value.machines.contains { $0.link is LinkConnecting }
        case .pair, .recall, .chat: model.link.value is LinkConnecting
        }
    }
}

private final class BackgroundPause {
    private var task = UIBackgroundTaskIdentifier.invalid

    func start(_ phone: RealPhoneModel)
    {
        task = UIApplication.shared.beginBackgroundTask { [weak self] in self?.finish() }
        phone.pause { self.finish() }
    }

    private func finish()
    {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}
