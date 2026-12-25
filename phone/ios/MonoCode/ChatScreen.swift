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
            ChatComposer(state: state.composer, replies: state.feed.replies, projectID: state.chat.projectId)
        }
        .background(Mono.background)
        .modifier(ChatBar(header: state.header, projectID: state.chat.projectId))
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
    @EnvironmentObject private var state: AppState
    @ObservedObject var header: ChatHeader
    let projectID: String

    func body(content: Content) -> some View
    {
        let project = state.projects?.first { $0.id == projectID }
        let place = [project?.displayName, project?.machine?.name ?? state.hostName].compactMap { $0 }
        content.pageBar(title: header.title, subtitle: place.joined(separator: " · "), running: header.working,
                        depth: state.chatDepth)
    }
}

private struct ChatComposer: View {
    @EnvironmentObject private var app: AppState
    let state: ComposerState
    let replies: ReplyStatus
    let projectID: String

    private var away: String? {
        if app.link is LinkOffline { return app.hostName }
        let machine = app.projects?.first { $0.id == projectID }?.machine
        return machine?.online == false ? machine?.name : nil
    }

    var body: some View {
        let closed = away.map { "\($0) can't be reached. You can read this chat, but not write in it." }
        Composer(state: state, closed: closed)
            .onChange(of: closed, initial: true) { _, text in
                if replies.away != (text != nil) { replies.away = text != nil }
                if let text { AccessibilityNotification.Announcement(text).post() }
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
            if header.working != working { header.working = working }
            composer.update(session: session?.meta, modelName: modelName, working: working, runID: session?.runId)
            question.update(prompt: session?.meta.pendingQuestion, runID: session?.runId)
        }
    }
}
