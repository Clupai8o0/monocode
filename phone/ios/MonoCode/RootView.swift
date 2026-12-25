import MonoCore
import SwiftUI

struct RootView: View {
    @ObservedObject var state: AppState

    private var path: Binding<[Route]> {
        let depth = state.path.count
        return Binding {
            state.path
        } set: { next in
            if next.count < depth {
                state.back(from: depth)
            }
        }
    }

    private struct Sheet: Identifiable {
        let value: NewSessionState
        var id: String { value.draftKey }
    }

    private var sheet: Binding<Sheet?> {
        Binding {
            state.screen is ScreenSessions ? state.newSession.map(Sheet.init) : nil
        } set: { presented in
            if presented == nil {
                state.closeSheet()
            }
        }
    }

    var body: some View {
        Group {
            if state.screen is ScreenPair {
                PairScreen()
            } else {
                NavigationStack(path: path) {
                    ProjectsScreen()
                        .navigationDestination(for: Route.self) { route in
                            switch route {
                            case .sessions(let project):
                                SessionsScreen(project: project)
                            case .chat(let chat):
                                ChatScreen(chat: chat, model: state.model, tap: state.chatTap)
                            case .recall:
                                RecallScreen()
                            case .courses:
                                Courses()
                            }
                        }
                }
            }
        }
        .modifier(PhoneMessages(visible: sheet.wrappedValue == nil && !state.addingMachine))
        .sheet(isPresented: $state.addingMachine) {
            PairScreen(adding: true)
                .modifier(PhoneMessages(visible: true))
        }
        .sheet(item: sheet, onDismiss: state.sheetDismissed) { item in
            NewSessionSheet(initial: item.value, model: state.model)
                .onAppear(perform: state.sheetAppeared)
                .modifier(PhoneMessages(visible: true))
        }
        .task(id: state.notice) {
            guard let message = state.notice else {
                return
            }
            AccessibilityNotification.Announcement(message).post()
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled && state.model.notice.value == message {
                state.model.dismissNotice()
            }
        }
    }
}
