import MonoCore
import SwiftUI

struct PairScreen: View {
    private enum Field {
        case address, token, name
    }

    @EnvironmentObject private var state: AppState
    @Environment(\.scenePhase) private var phase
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

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Image("AppMark")
                    .resizable()
                    .frame(width: 56, height: 56)
                    .clipShape(.rect(cornerRadius: 13, style: .continuous))
                    .accessibilityHidden(true)
                Text("Pair with a host")
                    .font(.title2.weight(.semibold))
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("pair-needed")
                instructions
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
            .font(.subheadline)
            .padding(.horizontal, 20)
            .padding(.top, 44)
            .padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: phase) { _, phase in
            if phase != .active {
                revealToken = false
            }
        }
    }

    private var instructions: some View {
        var code = AttributedString(" monocode-host pair --name phone ")
        code.font = .system(.footnote, design: .monospaced)
        code.foregroundColor = Mono.text
        code.backgroundColor = Mono.surfaceRaised
        return Text("On the host, run \(Text(code)) and paste the token.")
            .lineSpacing(2)
            .foregroundStyle(Mono.textMuted)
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
