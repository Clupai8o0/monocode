import MonoCore
import SwiftUI

/// Which model a new chat runs on, how hard it thinks, and what it may do by itself.
struct ModelSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    let model: any PhoneModel
    let catalog: ModelCatalog
    let harnesses: [String]
    let pick: NewSessionPick
    private let picker = NewSessionPicker.shared

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Model")
                    .font(.title2.bold())
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                CloseButton { dismiss() }
            }
            .padding(.leading, 20)
            .padding(.trailing, 14)
            .padding(.top, 24)
            .padding(.bottom, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if harnesses.count > 1 {
                        agents
                    }
                    if let models = catalog.models[pick.harness], !models.isEmpty {
                        VStack(spacing: 2) {
                            ForEach(models, id: \.id, content: modelRow)
                        }
                        .padding(4)
                        .background(Mono.surfaceRaised, in: .mono(20))
                        .padding(.horizontal, 16)
                    }
                    if let current = picker.model(pick: pick, catalog: catalog),
                       let setting = picker.effortSetting(model: current), !setting.options.isEmpty {
                        SectionTitle(text: "Effort")
                        efforts(setting)
                    }
                    SectionTitle(text: "May do without asking")
                    permissions
                    AgentErrors(catalog: catalog, offered: harnesses)
                        .padding(.horizontal, 20)
                        .padding(.top, 20)
                }
                .padding(.bottom, 24)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .foregroundStyle(Mono.text)
        .presentationBackground(Mono.surface)
        .presentationDetents([.fraction(0.7), .large])
        .presentationDragIndicator(.visible)
        .accessibilityIdentifier("model-sheet")
    }

    private func select(_ next: NewSessionPick)
    {
        let before = model.newSession.value?.pick
        model.pickNewSession(pick: next)
        if before != model.newSession.value?.pick {
            UISelectionFeedbackGenerator().selectionChanged()
        }
    }

    private var agents: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                ForEach(harnesses, id: \.self) { harness in
                    let on = harness == pick.harness
                    Button {
                        select(picker.withHarness(pick: pick, harness: harness, catalog: catalog))
                    } label: {
                        HStack(spacing: 7) {
                            HarnessIcon(harness: harness, size: 16)
                            Text(verbatim: DisplayNames.agent(harness))
                                .font(.subheadline.weight(.semibold))
                                .fixedSize()
                        }
                        .foregroundStyle(on ? Mono.text : Mono.textMuted)
                        .padding(.horizontal, 13)
                        .frame(minHeight: 36)
                        .background(on ? Mono.selected : Mono.surfaceRaised, in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(ChatButtonStyle())
                    .accessibilityAddTraits(on ? .isSelected : [])
                    .accessibilityIdentifier("harness-\(harness)")
                }
            }
            .padding(.horizontal, 16)
        }
        .scrollIndicators(.hidden)
        .padding(.bottom, 8)
    }

    private func modelRow(_ entry: HostModel) -> some View
    {
        let on = pick.model == entry.id
        let provider = entry.provider?.name.nonBlank
        return Button {
            select(picker.withModel(pick: pick, modelId: entry.id, catalog: catalog))
        } label: {
            HStack(spacing: 14) {
                HarnessIcon(harness: pick.harness, size: 20)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: entry.name).font(.headline)
                    if let provider {
                        Text(verbatim: provider).font(.footnote).foregroundStyle(Mono.textMuted)
                    }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                if on {
                    Image(systemName: "checkmark").font(.system(size: 16, weight: .semibold))
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
            .background(on ? Mono.selected : .clear, in: .mono(16))
            .contentShape(Rectangle())
        }
        .buttonStyle(ChatButtonStyle())
        .accessibilityLabel(Text(verbatim: entry.name))
        .accessibilityValue(Text(verbatim: provider ?? ""))
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("model-\(entry.id)")
    }

    @ViewBuilder private func efforts(_ setting: ModelSetting) -> some View
    {
        let picked = setting.options.firstIndex { $0.value == pick.modelSettings[setting.id] } ?? -1
        let tiles = HStack(spacing: 7) {
            ForEach(Array(setting.options.enumerated()), id: \.element.value) { index, option in
                Button {
                    select(picker.withSetting(pick: pick, settingId: setting.id, value: option.value, catalog: catalog))
                } label: {
                    VStack(spacing: 8) {
                        RoundedRectangle(cornerRadius: 5, style: .continuous)
                            .fill(index <= picked ? Mono.success : Mono.fillStrong)
                            .frame(width: 10, height: min(38, 14 + CGFloat(index) * 6))
                            .frame(height: 38, alignment: .bottom)
                        Text(verbatim: option.label)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(index == picked ? Mono.text : Mono.textMuted)
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                    }
                    .padding(.horizontal, 4)
                    .padding(.vertical, 10)
                    .frame(minWidth: typeSize.isAccessibilitySize ? 110 : 0, maxWidth: .infinity, minHeight: 78)
                    .background(index == picked ? Mono.selected : Mono.surfaceRaised, in: .mono(18))
                    .contentShape(Rectangle())
                }
                .buttonStyle(ChatButtonStyle())
                .accessibilityLabel(option.label)
                .accessibilityAddTraits(index == picked ? .isSelected : [])
                .accessibilityIdentifier("effort-\(option.value)")
            }
        }
        if typeSize.isAccessibilitySize || setting.options.count > 6 {
            ScrollView(.horizontal) { tiles.padding(.horizontal, 16) }.scrollIndicators(.hidden)
        } else {
            tiles.padding(.horizontal, 16)
        }
    }

    private static let modes = [
        "supervised": "Nothing",
        "auto-accept-edits": "Edit files",
        "auto": "Auto",
        "full-access": "Everything",
    ]

    private var permissions: some View {
        ChoiceLayout(spacing: 2) {
            ForEach(NewSessionKt.RUNTIME_MODES, id: \.self) { mode in
                let on = pick.runtimeMode == mode
                Button {
                    select(picker.withRuntimeMode(pick: pick, mode: mode))
                } label: {
                    Text(verbatim: Self.modes[mode] ?? NewSessionKt.RUNTIME_MODE_LABELS[mode] ?? mode)
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                        .foregroundStyle(!on ? Mono.textMuted : mode == "full-access" ? Mono.needsYou : Mono.text)
                        .padding(.horizontal, 10)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(on ? Mono.selected : .clear, in: .mono(16))
                        .contentShape(Rectangle())
                }
                .buttonStyle(ChatButtonStyle())
                .accessibilityAddTraits(on ? .isSelected : [])
                .accessibilityIdentifier("mode-\(mode)")
            }
        }
        .padding(4)
        .background(Mono.surfaceRaised, in: .mono(20))
        .padding(.horizontal, 16)
    }
}

/// Why an agent isn't in the list.
struct AgentErrors: View {
    let catalog: ModelCatalog
    let offered: [String]

    var body: some View {
        let missing = catalog.errors.keys.filter { !offered.contains($0) }.sorted()
        VStack(alignment: .leading, spacing: 4) {
            ForEach(missing, id: \.self) { harness in
                Text(verbatim: "\(DisplayNames.agent(harness)): \(catalog.errors[harness] ?? "")")
                    .font(.footnote)
                    .foregroundStyle(Mono.textMuted)
                    .lineLimit(3)
            }
        }
    }
}
