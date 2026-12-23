import MonoCore
import SwiftUI

// A second link may replace an unanswered prompt, even for the same address.
struct PhonePrompt: Identifiable {
    let id = UUID()
    let alert: Alert

    init(replacing prompt: PairingConfirmation)
    {
        alert = Alert(
            title: Text("Replace current pairing?"),
            message: Text("This link will connect your phone to \(prompt.address). Only continue if you trust this host."),
            primaryButton: .default(Text("Replace pairing")) { prompt.respond(KotlinBoolean(bool: true)) },
            secondaryButton: .cancel(Text("Keep pairing")) { prompt.respond(KotlinBoolean(bool: false)) }
        )
    }

    init(discarding respond: @escaping (KotlinBoolean) -> KotlinUnit)
    {
        alert = Alert(
            title: Text("Discard unsynced answers?"),
            message: Text("Removing this pairing will delete Recall answers saved only on this phone."),
            primaryButton: .destructive(Text("Discard answers")) { _ = respond(KotlinBoolean(bool: true)) },
            secondaryButton: .cancel(Text("Keep pairing")) { _ = respond(KotlinBoolean(bool: false)) }
        )
    }
}

struct PhoneMessages: ViewModifier {
    @EnvironmentObject private var state: AppState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @LocalState private var presented: PhonePrompt?
    let visible: Bool

    private var prompt: PhonePrompt? {
        visible ? state.discardRecall ?? state.confirmation : nil
    }

    func body(content: Content) -> some View
    {
        content
            .overlay(alignment: .bottom) {
                ZStack {
                    if visible, let message = state.notice {
                        Text(verbatim: message)
                            .font(.subheadline)
                            .lineSpacing(2)
                            .foregroundStyle(Mono.text)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 12)
                            .background(Mono.surfaceRaised, in: .rect(cornerRadius: 12))
                            .padding(.horizontal, 16)
                            .padding(.bottom, 12)
                            .accessibilityIdentifier("notice")
                            .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: 8)))
                    }
                }
                .animation(.easeOut(duration: 0.2), value: state.notice != nil)
                .allowsHitTesting(false)
            }
            .onChange(of: prompt?.id, initial: true) { _, _ in presented = prompt }
            .alert(item: $presented) { $0.alert }
    }
}

struct OfflineMachineLine: View {
    @EnvironmentObject private var state: AppState
    let projectID: String

    var body: some View {
        if let project = state.projects?.first(where: { $0.id == projectID }), project.machine?.online == false {
            let message = project.machineLabel(hostName: state.hostName)
            Text(verbatim: message)
                .font(.caption)
                .foregroundStyle(Mono.textMuted)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
                .padding(.vertical, 6)
                .background(Mono.surface)
                .onChange(of: message, initial: true) { _, text in
                    AccessibilityNotification.Announcement(text).post()
                }
        }
    }
}

struct ChatLinkLine: View {
    @EnvironmentObject private var state: AppState

    var body: some View {
        switch onEnum(of: state.link) {
        case .connecting, .online:
            EmptyView()
        case .offline:
            Text("Offline · retrying")
                .font(.caption)
                .foregroundStyle(Mono.needsYou)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
                .padding(.vertical, 4)
                .onAppear { AccessibilityNotification.Announcement("Offline · retrying").post() }
        case .unauthorized:
            HStack(spacing: 12) {
                Text("This phone was unpaired.")
                    .font(.caption)
                    .foregroundStyle(Mono.error)
                Spacer(minLength: 0)
                Button(action: state.model.unpair) {
                    Text("Pair again")
                        .font(.subheadline.weight(.medium))
                        .frame(minWidth: 44, minHeight: 44)
                        .foregroundStyle(Mono.accent)
                        .contentShape(Rectangle())
                }
            }
            .padding(.horizontal, 16)
            .onAppear { AccessibilityNotification.Announcement("This phone was unpaired. Pair again").post() }
        }
    }
}
