import MonoCore
import SwiftUI

// A second link may replace an unanswered prompt, even for the same address.
final class PhonePrompt: Identifiable {
    let id = UUID()
    private let address: String?
    private let name: String?
    private var respond: ((Bool) -> Void)?

    init(connecting prompt: PairingConfirmation)
    {
        address = prompt.address
        name = prompt.name
        respond = { _ = prompt.respond(KotlinBoolean(bool: $0)) }
    }

    init(discarding respond: @escaping (KotlinBoolean) -> KotlinUnit)
    {
        address = nil
        name = nil
        self.respond = { _ = respond(KotlinBoolean(bool: $0)) }
    }

    func answer(_ accepted: Bool)
    {
        let callback = respond
        respond = nil
        callback?(accepted)
    }

    @discardableResult
    func dismissed() -> Task<Void, Never>
    {
        // SwiftUI can clear the item just before invoking the button action.
        Task { @MainActor in self.answer(false) }
    }

    var alert: Alert {
        if let address {
            let through = name == nil ? "This link connects your phone to \(address)."
                : "This phone will use its projects and chats, through \(address)."
            return Alert(
                title: Text(verbatim: "Connect to \(name ?? "this machine")?"),
                message: Text(verbatim: "\(through) Only continue if you made this code or link yourself."),
                primaryButton: .default(Text("Connect")) { self.answer(true) },
                secondaryButton: .cancel { self.answer(false) }
            )
        }
        return Alert(
            title: Text("Discard unsynced answers?"),
            message: Text("Removing this machine will delete Recall answers saved only on this phone."),
            primaryButton: .destructive(Text("Discard answers")) { self.answer(true) },
            secondaryButton: .cancel(Text("Keep it")) { self.answer(false) }
        )
    }
}

struct PhoneMessages: ViewModifier {
    @EnvironmentObject private var state: AppState
    @LocalState private var presented: PhonePrompt?
    let visible: Bool
    var bottom: CGFloat = 12
    /// A chat shows notices itself, unless another page is on top of it.
    var coversChat = false

    private var prompt: PhonePrompt? {
        visible ? state.discardRecall ?? state.confirmation : nil
    }

    func body(content: Content) -> some View
    {
        content
            .overlay(alignment: .bottom) {
                if visible && (coversChat || !(state.screen is ScreenChat)) {
                    NoticeBubble(bottom: bottom)
                }
            }
            .onChange(of: prompt?.id, initial: true) { _, _ in
                presented?.answer(false)
                presented = prompt
            }
            .alert(item: Binding(get: { presented }, set: { [shown = presented] value in
                if value == nil { shown?.dismissed() }
                if shown?.id == presented?.id {
                    presented = value
                }
            })) { $0.alert }
            .onDisappear { _ = presented?.dismissed() }
    }
}

struct NoticeBubble: View {
    @EnvironmentObject private var state: AppState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let bottom: CGFloat

    var body: some View {
        ZStack {
            if let message = state.notice {
                Text(verbatim: message)
                    .font(.subheadline)
                    .lineSpacing(2)
                    .foregroundStyle(Mono.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .background(Mono.surfaceRaised, in: .mono(12))
                    .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Mono.stroke) }
                    .padding(.horizontal, 16)
                    .padding(.bottom, bottom)
                    .accessibilityIdentifier("notice")
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: 8)))
            }
        }
        .animation(.easeOut(duration: 0.2), value: state.notice != nil)
        .allowsHitTesting(false)
    }
}

struct ChatLinkLine: View {
    @EnvironmentObject private var state: AppState
    @LocalState private var removing = false

    var body: some View {
        if state.link is LinkUnauthorized {
            HStack(spacing: 12) {
                Text(verbatim: "\(state.hostName) no longer lets this phone in.")
                    .font(.footnote)
                    .foregroundStyle(Mono.error)
                Spacer(minLength: 0)
                Button { removing = true } label: {
                    Text(state.machines.count > 1 ? "Remove" : "Pair again")
                        .font(.subheadline.weight(.medium))
                        .frame(minWidth: 44, minHeight: 44)
                        .foregroundStyle(Mono.link)
                        .contentShape(Rectangle())
                }
            }
            .padding(.horizontal, 20)
            .onAppear { AccessibilityNotification.Announcement("This phone was unpaired.").post() }
            .confirmationDialog(Text(verbatim: "Remove \(state.hostName)?"), isPresented: $removing, titleVisibility: .visible) {
                Button("Remove", role: .destructive, action: state.model.unpair)
            } message: {
                Text("Its chats stay on it. To use it here again you need a new code from it.")
            }
        }
    }
}
