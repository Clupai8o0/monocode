import MonoCore
import SwiftUI

struct SessionGroup<Content: View>: View {
    let label: String
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: label).font(.caption).foregroundStyle(Mono.textFaint)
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
            }
        }
        if let models = catalog.models[pick.harness], !models.isEmpty {
            SessionGroup(label: "Model") {
                VStack(spacing: 2) {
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
                }
                .id(current.id)
            }
        }
        SessionGroup(label: "Permission") {
            Chips(options: NewSessionKt.RUNTIME_MODES.map {
                SettingChoice(value: $0, label: NewSessionKt.RUNTIME_MODE_LABELS[$0] ?? $0)
            }, selected: pick.runtimeMode, prefix: "mode") { mode in
                select(picker.withRuntimeMode(pick: pick, mode: mode))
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
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: entry.name)
                    .fontWeight(selected ? .medium : .regular)
                    .foregroundStyle(selected ? Mono.accent : Mono.text)
                if let provider {
                    Text(verbatim: provider).font(.caption).foregroundStyle(Mono.textMuted)
                }
            }
            .lineLimit(1)
        }
        .buttonStyle(ListRowStyle(minimumHeight: 44))
        .padding(.horizontal, -16)
        .accessibilityLabel(Text(verbatim: entry.name))
        .accessibilityValue(Text(verbatim: provider ?? ""))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("model-\(entry.id)")
    }
}

private struct Chips: View {
    let options: [SettingChoice]
    let selected: String?
    let prefix: String
    let select: (String) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(options, id: \.value) { option in
                    let active = option.value == selected
                    let danger = active && prefix == "mode" && option.value == "full-access"
                    Button {
                        select(option.value)
                    } label: {
                        Text(verbatim: option.label)
                            .fontWeight(.medium)
                            .fixedSize()
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .frame(minWidth: 44, minHeight: 44)
                            .foregroundStyle(danger ? Mono.error : active ? Mono.background : Mono.text)
                            .background(danger ? Mono.error.opacity(0.2) : active ? Mono.accent : Mono.surfaceRaised,
                                        in: .rect(cornerRadius: 10))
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
