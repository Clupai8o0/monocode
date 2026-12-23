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
    @Published var working = false

    init(title: String)
    {
        self.title = title
    }
}

private struct ChatBar: ViewModifier {
    @ObservedObject var header: ChatHeader

    func body(content: Content) -> some View
    {
        content.backBar(title: header.title, depth: 2)
            .toolbar {
                if header.working {
                    ToolbarItem(placement: .topBarTrailing) {
                        HStack(spacing: 6) {
                            RunningDot(size: 7)
                            Text("Working").font(.caption).foregroundStyle(Mono.textMuted)
                        }
                        .fixedSize()
                    }
                    .plainBarItem()
                }
            }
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
        header = ChatHeader(title: chat.title.nonBlank ?? "Session")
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
            let title = session?.meta.title.nonBlank ?? chat.title.nonBlank ?? "Session"
            let working = session?.status == "running" || session?.meta.busy == true
            if header.title != title { header.title = title }
            if header.working != working { header.working = working }
            composer.update(working: working, runID: session?.runId)
            question.update(prompt: session?.meta.pendingQuestion, runID: session?.runId)
        }
    }
}
