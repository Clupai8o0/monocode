import MonoCore
import SwiftUI
import UIKit

enum Route: Hashable {
    case sessions(HostProject)
    case chat(ScreenChat)
    case recall
    case courses
}

@MainActor
final class AppState: ObservableObject {
    let model: any PhoneModel
    @Published private(set) var screen: any Screen
    @Published private(set) var projects: [HostProject]?
    @Published private(set) var sessions: [SessionSummary]?
    @Published private(set) var hostName: String
    @Published private(set) var machines: [PhoneMachine]
    /// The sheet that connects one more machine is up.
    @Published var addingMachine = false
    @Published private(set) var link: any MonoCore.Link
    @Published private(set) var pairingBusy: Bool
    @Published private(set) var newSession: NewSessionState?
    @Published private(set) var recall: RecallState
    @Published private var coursesOpen = false
    private var sheetVisible = false
    @Published private(set) var notice: String?
    @Published private(set) var confirmation: PhonePrompt? {
        didSet { oldValue?.answer(false) }
    }
    @Published private(set) var discardRecall: PhonePrompt? {
        didSet { oldValue?.answer(false) }
    }

    private var lastProject: HostProject?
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
            let demo = FakePhoneModel(initialScreen: ScreenProjects.shared, initialLink: LinkOnline.shared)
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
                                   phoneName: UIDevice.current.name)
        return AppState(model: phone, launch: launch)
    }

    init(model: any PhoneModel, launch: Speed)
    {
        self.model = model
        screen = model.screen.value
        projects = model.projects.value
        hostName = model.host.value?.name.nonBlank ?? "MonoCode"
        machines = model.machines.value
        link = model.link.value
        pairingBusy = model.pairingBusy.value.boolValue
        recall = model.recall.value
        notice = model.notice.value
        self.launch = screen is ScreenProjects ? launch : nil
        if self.launch == nil { launch.finish(drawn: false) }

        observe(model.screen) { $0.show($1) }
        observe(model.projects) { $0.projects = $1 }
        observe(model.host) { $0.hostName = $1?.name.nonBlank ?? "MonoCode" }
        observe(model.machines) { $0.machines = $1 }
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

    func firstProjectAppeared()
    {
        if let launch {
            launch.afterFrame()
            self.launch = nil
            #if DEBUG || SPEED_LOG
            SpeedProbe.open(self)
            #endif
        }
    }

    func open(_ summary: SessionSummary)
    {
        guard model.screen.value is ScreenSessions, poppingFrom == nil else { return }
        chatTap = Speed("chat")
        let call = Speed("openSession")
        model.openSession(summary: summary)
        call.finish()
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
        if !(next is ScreenRecall) && coursesOpen { coursesOpen = false }
        if !(next is ScreenChat), screen is ScreenChat {
            chatTap?.finish(drawn: false)
            chatTap = nil
        }
        if let list = next as? ScreenSessions {
            // Preserve the middle path entry and its rows while returning from chat.
            if !(screen is ScreenChat && lastProject?.id == list.project.id) {
                lastProject = list.project
                sessions = model.sessions.value
            } else if let rows = model.sessions.value {
                sessions = rows
            }
        } else if next is ScreenPair {
            poppingFrom = nil
            sessions = nil
            lastProject = nil
        }
        screen = next
        finishPop()
    }

    var path: [Route] {
        path(for: screen)
    }

    private func path(for screen: any Screen) -> [Route]
    {
        switch onEnum(of: screen) {
        case .pair, .projects:
            return []
        case .recall:
            return coursesOpen ? [.recall, .courses] : [.recall]
        case .sessions(let list):
            return [.sessions(lastProject ?? list.project)]
        case .chat(let chat):
            guard let project = lastProject ?? projects?.first(where: { $0.id == chat.projectId }) else {
                return []
            }
            return [.sessions(project), .chat(chat)]
        }
    }

    func back(from depth: Int)
    {
        guard poppingFrom == nil, depth == path.count, path == path(for: model.screen.value) else {
            return
        }
        poppingFrom = depth
        if coursesOpen && screen is ScreenRecall {
            coursesOpen = false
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
        guard poppingFrom == nil, model.screen.value is ScreenRecall else { return }
        coursesOpen = true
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
        if screen is ScreenSessions, let chat = model.screen.value as? ScreenChat {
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
        while model.link.value is LinkConnecting && !Task.isCancelled && ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(100))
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
