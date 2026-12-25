import MonoCore
import SwiftUI

struct MoreScreen: View {
    @EnvironmentObject private var state: AppState
    @EnvironmentObject private var board: FeedState
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                PageTitle(text: "More") {}
                LazyVGrid(columns: [GridItem(.adaptive(minimum: typeSize.isAccessibilitySize ? 150 : 78), spacing: 8, alignment: .top)],
                          alignment: .leading, spacing: 16) {
                    ForEach(board.feed.machines, id: \.id) { machine in
                        tile(name: machine.name, detail: activity(machine), action: state.openMachines) {
                            MachineTile(machine: machine)
                        }
                    }
                    tile(name: "Add", detail: "A machine", action: { state.addingMachine = true }) {
                        Image(systemName: "plus")
                            .font(.system(size: 22, weight: .medium))
                            .foregroundStyle(Mono.text)
                            .frame(width: 52, height: 52)
                            .background(Mono.surface, in: .mono(17))
                    }
                    .accessibilityIdentifier("add-machine")
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                learn
                    .padding(.horizontal, 16)
                    .padding(.top, 24)
            }
            .padding(.bottom, 12)
        }
        .scrollIndicators(.hidden)
        .refreshable { [state] in await state.refresh() }
        .accessibilityIdentifier("more-list")
    }

    private func activity(_ machine: FeedMachine) -> String
    {
        guard machine.link is LinkOnline, !machine.outdated else { return machine.status }
        return board.feed.activity(on: machine.id)
    }

    private func tile<Icon: View>(name: String, detail: String, action: @escaping () -> Void,
                                  @ViewBuilder icon: () -> Icon) -> some View
    {
        Button(action: action) {
            VStack(spacing: 0) {
                icon().padding(.bottom, 8)
                Text(verbatim: name)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Mono.text)
                Text(verbatim: detail)
                    .font(.caption)
                    .foregroundStyle(Mono.textMuted)
            }
            .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(ChatButtonStyle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
        .accessibilityValue(detail)
        .accessibilityAddTraits(.isButton)
    }

    private var learn: some View {
        Button(action: state.model.openRecall) {
            VStack(alignment: .leading, spacing: 2) {
                Image(systemName: "graduationcap")
                    .font(.system(size: 22, weight: .regular))
                    .foregroundStyle(Mono.text)
                    .padding(.bottom, 16)
                Text("Learn")
                    .font(.headline)
                    .foregroundStyle(Mono.text)
                Text(verbatim: due)
                    .font(.footnote)
                    .foregroundStyle(Mono.textMuted)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Mono.surface, in: .mono(Mono.radiusCard))
            .contentShape(Rectangle())
        }
        .buttonStyle(ChatButtonStyle())
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("recall")
    }

    private var due: String {
        guard let items = state.recall.queue?.items else { return "Cards from your courses" }
        return switch items.count {
        case 0: "Nothing due"
        case 1: "1 card due"
        default: "\(items.count) cards due"
        }
    }
}

private extension Feed {
    func activity(on machine: String) -> String
    {
        let waiting = needsYou.count { $0.machineId == machine }
        if waiting > 0 { return waiting == 1 ? "1 needs you" : "\(waiting) need you" }
        let busy = working.count { $0.machineId == machine }
        return busy > 0 ? "\(busy) working" : "Quiet"
    }
}

private struct MachineTile: View {
    let machine: FeedMachine

    var body: some View {
        Image(systemName: "desktopcomputer")
            .font(.system(size: 21, weight: .regular))
            .foregroundStyle(Mono.text)
            .frame(width: 52, height: 52)
            .background(Mono.surface, in: .mono(17))
            .overlay(alignment: .bottomTrailing) {
                Circle()
                    .fill(machine.color)
                    .frame(width: 13, height: 13)
                    .padding(3)
                    .background(Mono.background, in: Circle())
                    .offset(x: 4, y: 4)
            }
    }
}

struct MachinesScreen: View {
    @EnvironmentObject private var state: AppState
    @EnvironmentObject private var board: FeedState
    @LocalState private var removing: FeedMachine?

    var body: some View {
        let machines = board.feed.machines
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(machines, id: \.id) { machine in
                    row(machine, twin: machines.contains { $0.id != machine.id && $0.name == machine.name })
                }
            }
            .padding(.vertical, 4)
        }
        .refreshable { [state] in await state.refresh() }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Mono.background)
        .pageBar(title: "Machines") {
            Button { state.addingMachine = true } label: {
                Image(systemName: "plus")
                    .font(.system(size: 21, weight: .medium))
                    .foregroundStyle(Mono.text)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(ChatButtonStyle())
            .accessibilityLabel("Connect another machine")
            .accessibilityIdentifier("add-machine")
        }
        .confirmationDialog(Text(verbatim: "Remove \(removing?.name ?? "this machine")?"),
                            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                            titleVisibility: .visible, presenting: removing) { machine in
            Button("Remove", role: .destructive) { state.remove(machine: machine.id) }
        } message: { _ in
            Text("Its chats stay on it. To use it here again you need a new code from it.")
        }
    }

    private func row(_ machine: FeedMachine, twin: Bool) -> some View
    {
        let detail = twin ? state.machines.first { $0.id == machine.id }?.detail.nonBlank : nil
        let status = [status(machine), detail].compactMap { $0 }.joined(separator: " · ")
        return HStack(spacing: 14) {
            MachineTile(machine: machine)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: machine.name)
                    .font(.headline)
                    .foregroundStyle(Mono.text)
                Text(verbatim: status)
                    .font(.subheadline)
                    .foregroundStyle(Mono.textMuted)
            }
            .lineLimit(2)
            .accessibilityElement(children: .combine)
            Spacer(minLength: 0)
            Menu {
                Button("Remove from this phone", systemImage: "trash", role: .destructive) { removing = machine }
                    .tint(Mono.error)
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(Mono.textMuted)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .disabled(state.pairingBusy)
            .accessibilityLabel("More for \(machine.name)")
            .accessibilityIdentifier("machine-more-\(machine.id)")
        }
        .padding(.leading, 20)
        .padding(.trailing, 8)
        .frame(minHeight: 76)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("machine-\(machine.id)")
    }

    private func status(_ machine: FeedMachine) -> String
    {
        guard machine.link is LinkOnline, !machine.outdated else { return machine.status }
        return board.feed.activity(on: machine.id)
    }
}
