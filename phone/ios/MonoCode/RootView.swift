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

    // One id for as long as the sheet is up: it stays the same sheet when another project is picked in it.
    private struct Sheet: Identifiable {
        let value: NewSessionState
        let id = 0
    }

    private var sheet: Binding<Sheet?> {
        Binding {
            state.screen is ScreenChat || state.screen is ScreenPair ? nil : state.newSession.map(Sheet.init)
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
                    HomeScreen()
                        .navigationDestination(for: Route.self) { route in
                            switch route {
                            case .project(let project):
                                ProjectScreen(opened: project)
                            case .machines:
                                MachinesScreen()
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
        .environmentObject(state.board)
        .modifier(PhoneMessages(visible: sheet.wrappedValue == nil && !state.addingMachine,
                                bottom: state.screen is ScreenPair || state.screen is ScreenRecall ? 12 : 88))
        .sheet(isPresented: $state.addingMachine) {
            PairScreen(adding: true)
                .modifier(PhoneMessages(visible: true))
        }
        .sheet(item: sheet, onDismiss: state.sheetDismissed) { item in
            NewChatSheet(initial: item.value, model: state.model)
                .environmentObject(state.board)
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
