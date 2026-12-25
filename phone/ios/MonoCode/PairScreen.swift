import MonoCore
import SwiftUI

struct PairScreen: View {
    private enum Field {
        case link, address, token, name
    }

    /// Shown over the projects, to add one more machine.
    var adding = false

    @EnvironmentObject private var state: AppState
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    @LocalState private var link = ""
    @LocalState private var scanning = false
    @LocalState private var scanned: String?
    @LocalState private var manual = false
    @LocalState private var address = ""
    @LocalState private var token = ""
    @LocalState private var name = "Phone"
    @LocalState private var revealToken = false
    @FocusState private var focus: Field?

    private var baseURL: String {
        var result = address.trimmingCharacters(in: .whitespacesAndNewlines)
        while result.last == "/" {
            result.removeLast()
        }
        return result
    }

    private var trimmedToken: String {
        token.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var canPair: Bool {
        !state.pairingBusy && !baseURL.isEmpty && Pairing.companion.TOKEN.matches(input: trimmedToken)
    }

    private func submit()
    {
        guard canPair, !state.model.pairingBusy.value.boolValue, state.model.acceptsAddress(baseURL) else {
            return
        }
        let device = name.trimmingCharacters(in: .whitespacesAndNewlines)
        state.model.pair(baseUrl: baseURL, token: trimmedToken, name: device.isEmpty ? "Phone" : device)
    }

    private func connect()
    {
        focus = nil
        state.model.receive(text: link)
        // The link lets a phone in, so it doesn't stay on screen once it was taken.
        if state.model.pairingConfirmation.value != nil {
            link = ""
        }
    }

    private func scan()
    {
        focus = nil
        Task {
            if await CodeScanner.allowed() {
                scanning = true
            } else {
                state.model.showNotice(message: "Allow the camera in Settings, or paste the link.")
            }
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: .top) {
                    Image("AppMark")
                        .resizable()
                        .frame(width: 56, height: 56)
                        .clipShape(.rect(cornerRadius: 13, style: .continuous))
                        .accessibilityHidden(true)
                    Spacer()
                    if adding {
                        Button("Close") { dismiss() }
                            .foregroundStyle(Mono.textMuted)
                            .frame(minWidth: 44, minHeight: 44)
                            .accessibilityIdentifier("pair-close")
                    }
                }
                Text(adding ? "Connect another machine" : "Connect a machine")
                    .font(.title2.weight(.semibold))
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("pair-needed")
                if manual {
                    addressForm
                } else {
                    codeForm
                }
                Button(manual ? "Use a code instead" : "Use an address and a token") {
                    focus = nil
                    manual.toggle()
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Mono.textMuted)
                .frame(maxWidth: .infinity, minHeight: 44)
                .accessibilityIdentifier("pair-manual")
            }
            .font(.subheadline)
            .padding(.horizontal, 20)
            .padding(.top, adding ? 24 : 44)
            .padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Mono.background)
        .foregroundStyle(Mono.text)
        .fullScreenCover(isPresented: $scanning, onDismiss: useScanned) {
            scanner
        }
        .onChange(of: phase) { _, phase in
            if phase != .active {
                revealToken = false
            }
            // A code scanned with the Camera app comes back as a link, and its question can't show over this one.
            if phase == .background {
                scanning = false
            }
        }
        .onChange(of: state.pairingBusy) { was, busy in
            // A failure leaves its reason on screen, and the form with it.
            if adding && was && !busy && state.model.notice.value == nil {
                dismiss()
            }
        }
    }

    // The question that follows can't be shown while the camera is still closing.
    private func useScanned()
    {
        guard let text = scanned else { return }
        scanned = nil
        state.model.receive(text: text)
    }

    private var scanner: some View {
        CodeScanner { text in
            scanned = text
            scanning = false
        }
        .ignoresSafeArea()
        .overlay(alignment: .bottom) {
            Button("Cancel") { scanning = false }
                .buttonStyle(PrimaryButtonStyle())
                .padding(20)
        }
    }

    @ViewBuilder private var codeForm: some View {
        Text("On your Mac, open MonoCode's settings, choose Connections, then Connect a phone. On a server, run \(code("monocode-host connect")).")
            .lineSpacing(2)
            .foregroundStyle(Mono.textMuted)
        if CodeScanner.isSupported {
            Button("Scan the code", action: scan)
                .buttonStyle(PrimaryButtonStyle())
                .disabled(state.pairingBusy)
                .accessibilityIdentifier("pair-scan")
        }
        field("Or paste the link", .link) {
            TextField("Link", text: $link, prompt: Text("monocode://connect…").foregroundStyle(Mono.textFaint))
                .keyboardType(.URL)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .submitLabel(.go)
                .focused($focus, equals: .link)
                .onSubmit(connect)
                .accessibilityIdentifier("pair-link")
        }
        Button(action: connect) {
            if state.pairingBusy {
                ProgressView().controlSize(.small).tint(Mono.textMuted)
            } else {
                Text("Connect")
            }
        }
        .buttonStyle(PrimaryButtonStyle())
        .disabled(state.pairingBusy || link.isEmpty)
        .accessibilityLabel("Connect")
        .accessibilityIdentifier("pair-connect")
    }

    @ViewBuilder private var addressForm: some View {
        Text("On the machine, run \(code("monocode-host pair --name phone")) and paste the token.")
            .lineSpacing(2)
            .foregroundStyle(Mono.textMuted)
        field("Host address", .address) {
            TextField("Host address", text: $address,
                      prompt: Text("https://vivobook.tailnet.ts.net").foregroundStyle(Mono.textFaint))
                .keyboardType(.URL)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .submitLabel(.next)
                .focused($focus, equals: .address)
                .onSubmit { focus = .token }
                .accessibilityIdentifier("pair-address")
        }
        field("Token", .token) {
            TokenField(text: $token, secure: !revealToken, focused: focus == .token) { editing in
                if editing {
                    focus = .token
                } else if focus == .token {
                    focus = nil
                }
            } next: {
                focus = .name
            }
            .frame(minHeight: 44)
            Button {
                revealToken.toggle()
            } label: {
                Text(revealToken ? "Hide" : "Show")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Mono.textMuted)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                    .fixedSize()
            }
        }
        field("Name", .name) {
            TextField("Name", text: $name)
                .submitLabel(.done)
                .focused($focus, equals: .name)
                .onSubmit(submit)
                .accessibilityIdentifier("pair-name")
        }
        Button(action: submit) {
            if state.pairingBusy {
                ProgressView().controlSize(.small).tint(Mono.textMuted)
            } else {
                Text("Pair")
            }
        }
        .buttonStyle(PrimaryButtonStyle())
        .disabled(!canPair)
        .accessibilityLabel("Pair")
        .accessibilityIdentifier("pair-submit")
    }

    private func code(_ command: String) -> Text
    {
        var code = AttributedString(" \(command) ")
        code.font = .system(.footnote, design: .monospaced)
        code.foregroundColor = Mono.text
        code.backgroundColor = Mono.surfaceRaised
        return Text(code)
    }

    private func field(_ label: String, _ id: Field, @ViewBuilder content: () -> some View) -> some View
    {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: label)
                .font(.footnote)
                .foregroundStyle(Mono.textMuted)
                .accessibilityHidden(true)
            HStack(spacing: 8, content: content)
                .padding(.horizontal, 12)
                .frame(minHeight: 50)
                .background {
                    RoundedRectangle(cornerRadius: Mono.radiusField, style: .continuous)
                        .fill(Mono.fill)
                        .onTapGesture { focus = id }
                        .accessibilityHidden(true)
                }
                .overlay {
                    RoundedRectangle(cornerRadius: Mono.radiusField, style: .continuous)
                        .strokeBorder(focus == id ? Mono.strokeStrong : Mono.stroke, lineWidth: 1)
                        .allowsHitTesting(false)
                }
        }
    }
}
