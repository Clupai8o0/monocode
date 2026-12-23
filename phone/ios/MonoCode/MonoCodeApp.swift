import MonoCore
import SwiftUI

// Refer to the property wrapper explicitly so builds don't need the SwiftUI State macro plug-in.
typealias LocalState<Value> = SwiftUI.State<Value>

@main
struct MonoCodeApp: App {
    @Environment(\.scenePhase) private var phase
    @LocalState private var state: AppState?

    init()
    {
        _state = State(initialValue: AppState.load())
        Mono.configureBars()
    }

    var body: some Scene {
        WindowGroup {
            ZStack {
                Mono.background.ignoresSafeArea()
                if let state {
                    RootView(state: state)
                        .environmentObject(state)
                } else {
                    Text("Couldn't read the pairing. Unlock this iPhone and try again.")
                        .padding(16)
                        .accessibilityIdentifier("notice")
                }
            }
            .foregroundStyle(Mono.text)
            .tint(Mono.accent)
            .onChange(of: phase, initial: true) { _, phase in
                if phase == .active && state == nil {
                    state = AppState.load()
                }
                state?.update(phase: phase)
            }
            .onOpenURL { url in
                if state == nil {
                    state = AppState.load()
                    state?.update(phase: phase)
                }
                (state?.model as? RealPhoneModel)?.receive(url)
            }
        }
    }
}
