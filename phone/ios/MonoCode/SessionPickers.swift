import MonoCore
import SwiftUI

struct SessionGroup<Content: View>: View {
    let label: String
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: label).font(.caption).foregroundStyle(Mono.textMuted)
            content()
        }
    }
}

struct SessionPickers: View {
    let model: any PhoneModel
    let catalog: ModelCatalog
    let harnesses: [String]
    let pick: NewSessionPick
    private let picker = NewSessionPicker.shared

    var body: some View {
        SessionGroup(label: "Harness") {
            Chips(options: harnesses.map { SettingChoice(value: $0, label: NewSessionKt.HARNESS_LABELS[$0] ?? $0) },
                  selected: pick.harness, prefix: "harness") { harness in
                select(picker.withHarness(pick: pick, harness: harness, catalog: catalog))
            } icon: { HarnessIcon(harness: $0, size: 16) }
        }
        if let models = catalog.models[pick.harness], !models.isEmpty {
            SessionGroup(label: "Model") {
                VStack(spacing: 4) {
                    ForEach(models, id: \.id) { entry in
                        modelButton(entry)
                    }
                }
            }
        }
        if let current = picker.model(pick: pick, catalog: catalog),
           let setting = picker.effortSetting(model: current), !setting.options.isEmpty {
            SessionGroup(label: setting.label.nonBlank ?? "Reasoning") {
                Chips(options: setting.options, selected: pick.modelSettings[setting.id], prefix: "effort") { value in
                    select(picker.withSetting(pick: pick, settingId: setting.id, value: value, catalog: catalog))
                } icon: { value in
                    if let level = EffortLevel.bars(for: value) { EffortMeterView(level: level) }
                }
                .id(current.id)
            }
        }
        SessionGroup(label: "Permission") {
            Chips(options: NewSessionKt.RUNTIME_MODES.map {
                SettingChoice(value: $0, label: NewSessionKt.RUNTIME_MODE_LABELS[$0] ?? $0)
            }, selected: pick.runtimeMode, prefix: "mode") { mode in
                select(picker.withRuntimeMode(pick: pick, mode: mode))
            } icon: { mode in
                PermissionIcon(mode: mode)
            }
        }
    }

    private func select(_ next: NewSessionPick)
    {
        let before = model.newSession.value?.pick
        model.pickNewSession(pick: next)
        if before != model.newSession.value?.pick {
            UISelectionFeedbackGenerator().selectionChanged()
        }
    }

    private func modelButton(_ entry: HostModel) -> some View
    {
        let selected = pick.model == entry.id
        let provider = entry.provider?.name.nonBlank
        return Button {
            select(picker.withModel(pick: pick, modelId: entry.id, catalog: catalog))
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: entry.name)
                        .fontWeight(selected ? .semibold : .regular)
                        .foregroundStyle(Mono.text)
                    if let provider {
                        Text(verbatim: provider).font(.caption).foregroundStyle(Mono.textMuted)
                    }
                }
                Spacer(minLength: 8)
                if selected {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Mono.text)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(selected ? Mono.fillStrong : .clear, in: .mono(Mono.radiusRow))
            .contentShape(Rectangle())
        }
        .buttonStyle(ChatButtonStyle())
        .accessibilityLabel(Text(verbatim: entry.name))
        .accessibilityValue(Text(verbatim: provider ?? ""))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("model-\(entry.id)")
    }
}

private struct Chips<Icon: View>: View {
    let options: [SettingChoice]
    let selected: String?
    let prefix: String
    let select: (String) -> Void
    @ViewBuilder let icon: (String) -> Icon

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(options, id: \.value) { option in
                    let active = option.value == selected
                    let fullAccess = active && prefix == "mode" && option.value == "full-access"
                    Button {
                        select(option.value)
                    } label: {
                        HStack(spacing: 6) {
                            icon(option.value)
                            Text(verbatim: option.label)
                                .fontWeight(.medium)
                                .fixedSize()
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .frame(minWidth: 44, minHeight: 44)
                        .foregroundStyle(fullAccess ? Mono.needsYou : Mono.text)
                        .background(active ? Mono.fillStrong : Mono.fill, in: .mono(Mono.radiusChip))
                        .overlay {
                            if active {
                                RoundedRectangle(cornerRadius: Mono.radiusChip, style: .continuous)
                                    .strokeBorder(Mono.strokeStrong)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(ChatButtonStyle())
                    .accessibilityAddTraits(active ? .isSelected : [])
                    .accessibilityIdentifier("\(prefix)-\(option.value)")
                }
            }
        }
        .scrollIndicators(.hidden)
    }
}
