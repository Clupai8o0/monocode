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

    private var sheet: Binding<Bool> {
        Binding {
            state.newSession != nil && state.screen is ScreenSessions
        } set: { presented in
            if !presented {
                state.model.closeNewSession()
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
                                Mono.background.ignoresSafeArea()
                                    .backBar(title: "Recall")
                            }
                        }
                }
            }
        }
        .modifier(PhoneMessages(visible: !sheet.wrappedValue))
        .sheet(isPresented: sheet) {
            NavigationStack {
                Mono.background.ignoresSafeArea()
                    .navigationTitle("New session")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(action: state.model.closeNewSession) {
                                Text("Close")
                                    .frame(minWidth: 44, minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                        }
                    }
            }
            .tint(Mono.accent)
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
