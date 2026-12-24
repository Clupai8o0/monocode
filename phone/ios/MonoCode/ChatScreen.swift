import SwiftUI
import MonoCore

struct ChatScreen: View {
    @StateObject private var state: ChatState

    init(chat: ScreenChat, model: any PhoneModel, tap: Speed?)
    {
        _state = StateObject(wrappedValue: ChatState(chat: chat, model: model, tap: tap))
    }

    var body: some View {
        VStack(spacing: 0) {
            ChatLinkLine()
            OfflineMachineLine(projectID: state.chat.projectId)
            GeometryReader { space in
                VStack(spacing: 0) {
                    Transcript(feed: state.feed) { approval, decision in
                        guard let run = approval.runID, state.isCurrent else { return }
                        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                        state.model.approve(runId: run, requestId: approval.requestID, decision: decision)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .overlay(alignment: .top) {
                        LinearGradient(
                            colors: [Mono.background, Mono.background.opacity(0)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                        .frame(height: 14)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                    }
                    .overlay(alignment: .bottom) { NoticeBubble(bottom: 8) }
                    QuestionSlot(state: state.question, available: space.size.height, model: state.model)
                        .environmentObject(state.feed.replies)
                }
            }
            Composer(state: state.composer)
        }
        .background(Mono.background)
        .modifier(ChatBar(header: state.header))
        .task { await state.collect() }
        .task {
            for await pending in state.model.pendingReplies {
                state.feed.replies.pending = pending
            }
        }
        #if DEBUG || SPEED_LOG
        .task {
            guard state.chat.sessionId == "bigchat", let demo = state.model as? FakePhoneModel else { return }
            while !Task.isCancelled && state.isCurrent {
                do {
                    try await Task.sleep(for: .milliseconds(80))
                } catch {
                    return
                }
                if state.isCurrent { demo.advanceBigChat() }
            }
        }
        #endif
    }
}

private final class ChatHeader: ObservableObject {
    @Published var title: String
    @Published var harness = ""
    @Published var modelName = ""
    @Published var working = false

    init(title: String)
    {
        self.title = title
    }
}

private struct ChatBar: ViewModifier {
    @EnvironmentObject private var state: AppState
    @ObservedObject var header: ChatHeader

    func body(content: Content) -> some View
    {
        content
            .navigationBarBackButtonHidden()
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        state.back(from: 2)
                    } label: {
                        Image(systemName: "chevron.left")
                            .font(.headline)
                            .foregroundStyle(Mono.text)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("←")
                    .accessibilityHint("Goes back")
                    .accessibilityInputLabels(["Back"])
                    .accessibilityIdentifier("back")
                }
                .plainBarItem()
                ToolbarItem(placement: .principal) {
                    HStack(spacing: 8) {
                        if !header.harness.isEmpty {
                            HarnessIcon(harness: header.harness, size: 16)
                        }
                        VStack(spacing: 2) {
                            Text(verbatim: header.title)
                                .font(.headline)
                                .foregroundStyle(Mono.text)
                                .lineLimit(1)
                            Group {
                                if header.working {
                                    HStack(spacing: 6) {
                                        RunningDot(size: 7)
                                        Text("Working")
                                    }
                                } else if !header.modelName.isEmpty {
                                    Text(verbatim: header.modelName)
                                }
                            }
                            .font(.caption)
                            .foregroundStyle(Mono.textMuted)
                            .lineLimit(1)
                        }
                    }
                    .accessibilityAddTraits(.isHeader)
                }
            }
            .background(PopGesture())
    }
}

// The screen owns these objects but each child subscribes only to its own changes.
private final class ChatState: ObservableObject {
    let model: any PhoneModel
    let chat: ScreenChat
    let header: ChatHeader
    let question = QuestionState()
    let composer: ComposerState
    let feed: TranscriptFeed

    var isCurrent: Bool { model.screen.value as? ScreenChat == chat }

    init(chat: ScreenChat, model: any PhoneModel, tap: Speed?)
    {
        self.model = model
        self.chat = chat
        header = ChatHeader(title: DisplayNames.sessionTitle(chat.title, harness: ""))
        feed = TranscriptFeed(tap: tap)
        composer = ComposerState(model: model, chat: chat, feed: feed)
    }

    func collect() async
    {
        for await session in model.session {
            guard !Task.isCancelled, isCurrent else { continue }
            if let session, session.meta.id != chat.sessionId || session.projectId != chat.projectId {
                continue
            }
            feed.receive(session)
            let harness = session?.meta.harness ?? ""
            let title = DisplayNames.sessionTitle(session?.meta.title ?? chat.title, harness: harness)
            let modelName = session.map {
                DisplayNames.modelName(model: model, projectId: chat.projectId,
                                       harness: $0.meta.harness, modelId: $0.meta.model)
            } ?? ""
            let working = session?.status == "running" || session?.meta.busy == true
            if header.title != title { header.title = title }
            if header.harness != harness { header.harness = harness }
            if header.modelName != modelName { header.modelName = modelName }
            if header.working != working { header.working = working }
            composer.update(session: session?.meta, modelName: modelName, working: working, runID: session?.runId)
            question.update(prompt: session?.meta.pendingQuestion, runID: session?.runId)
        }
    }
}
