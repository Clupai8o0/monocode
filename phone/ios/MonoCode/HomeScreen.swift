import MonoCore
import SwiftUI

struct HomeScreen: View {
    @EnvironmentObject private var state: AppState
    // A tab is made on its first visit and kept, so it is still where it was left.
    @LocalState private var visited: Set<HomeTab> = []

    var body: some View {
        ZStack {
            ForEach(HomeTab.allCases, id: \.self) { tab in
                if tab == state.tab || visited.contains(tab) {
                    page(tab)
                        .opacity(tab == state.tab ? 1 : 0)
                        .allowsHitTesting(tab == state.tab)
                        .accessibilityHidden(tab != state.tab)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Mono.background)
        .safeAreaInset(edge: .top, spacing: 0) {
            // What scrolls stays out from behind the clock.
            Color.clear.frame(height: 0).background(Mono.background)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { HomeBar() }
        .toolbarVisibility(.hidden, for: .navigationBar)
        .background(PopGesture())
        .onChange(of: state.tab, initial: true) { _, tab in visited.insert(tab) }
    }

    @ViewBuilder private func page(_ tab: HomeTab) -> some View
    {
        switch tab {
        case .chats: ChatsScreen()
        case .projects: ProjectsScreen()
        case .more: MoreScreen()
        }
    }
}

private extension HomeTab {
    var name: String {
        switch self {
        case .chats: "Chats"
        case .projects: "Projects"
        case .more: "More"
        }
    }

    var symbol: String {
        switch self {
        case .chats: "bubble.left.and.bubble.right"
        case .projects: "folder"
        case .more: "square.grid.2x2"
        }
    }
}

private struct HomeBar: View {
    @EnvironmentObject private var state: AppState
    @EnvironmentObject private var board: FeedState

    var body: some View {
        VStack(spacing: 10) {
            if state.tab != .chats, let chat = board.feed.needsYou.first {
                NeedsYouBar(chat: chat) { state.open(chat) }
            }
            HStack(spacing: 10) {
                HStack(spacing: 0) {
                    ForEach(HomeTab.allCases, id: \.self, content: button)
                }
                .padding(5)
                .frame(height: 64)
                .background(Mono.bar, in: Capsule())
                .accessibilityElement(children: .contain)
                .accessibilityAddTraits(.isTabBar)
                NewChatButton { state.model.openNewChat(project: nil) }
            }
            // As in Apple's own tab bar: a long press shows it large instead.
            .dynamicTypeSize(...DynamicTypeSize.large)
        }
        .padding(.horizontal, 14)
        .padding(.top, 24)
        .padding(.bottom, 4)
        .background {
            LinearGradient(stops: [.init(color: Mono.background.opacity(0), location: 0),
                                   .init(color: Mono.background.opacity(0.94), location: 0.5)],
                           startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea()
                .allowsHitTesting(false)
        }
    }

    private func button(_ tab: HomeTab) -> some View
    {
        let selected = state.tab == tab
        return Button {
            state.select(tab)
        } label: {
            VStack(spacing: 3) {
                Image(systemName: tab.symbol)
                    .font(.system(size: 21, weight: .regular))
                    .frame(height: 25)
                Text(verbatim: tab.name)
                    .font(.system(size: 11, weight: .semibold))
            }
            .foregroundStyle(selected ? Mono.text : Mono.textMuted)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(selected ? Mono.fillStrong : .clear, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(tab.name)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("tab-\(tab.name.lowercased())")
        .accessibilityShowsLargeContentViewer {
            Label(tab.name, systemImage: tab.symbol)
        }
    }
}

struct NewChatButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "square.and.pencil")
                .font(.system(size: 23, weight: .medium))
                .foregroundStyle(Mono.onPrimary)
                .frame(width: 64, height: 64)
                .background(Mono.primary, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(ChatButtonStyle())
        .accessibilityLabel("New chat")
        .accessibilityIdentifier("new-chat")
        .accessibilityShowsLargeContentViewer {
            Label("New chat", systemImage: "square.and.pencil")
        }
    }
}

private struct NeedsYouBar: View {
    let chat: FeedChat
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 12) {
                ProjectMascotView(cwd: chat.project?.cwd ?? "", size: 32)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: chat.title)
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Mono.text)
                    Text("Needs you")
                        .font(.system(size: 13))
                        .foregroundStyle(Mono.needsYou)
                }
                .lineLimit(1)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Mono.text)
            }
            .padding(.leading, 12)
            .padding(.trailing, 20)
            .frame(height: 56)
            .background(Mono.bar, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(ChatButtonStyle())
        .dynamicTypeSize(...DynamicTypeSize.large)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(chat.title), needs you")
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("needs-you-bar")
        .accessibilityShowsLargeContentViewer {
            Text(verbatim: "\(chat.title) needs you")
        }
    }
}

struct PageTitle<Trailing: View>: View {
    let text: String
    @ViewBuilder let trailing: () -> Trailing

    var body: some View {
        HStack(spacing: 12) {
            Text(verbatim: text)
                .font(.largeTitle.bold())
                .foregroundStyle(Mono.text)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            trailing()
        }
        .padding(.horizontal, 20)
        .frame(minHeight: 60)
    }
}

struct SectionTitle: View {
    let text: String

    var body: some View {
        Text(verbatim: text)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Mono.textMuted)
            .padding(.horizontal, 20)
            .padding(.top, 20)
            .padding(.bottom, 8)
            .accessibilityAddTraits(.isHeader)
    }
}
