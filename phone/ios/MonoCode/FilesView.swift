import MonoCore
import SwiftUI

/// One folder's files. For inside a lazy stack.
struct FilesRows: View {
    @ObservedObject var files: Held<FilesModel, FilesState>
    let machine: String

    var body: some View {
        if let state = files.value, let model = files.model {
            if !state.folder.isEmpty {
                Button(action: model.up) {
                    HStack(spacing: 14) {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 15, weight: .semibold))
                            .frame(width: 26)
                        Text(verbatim: state.folder)
                            .font(.subheadline.weight(.semibold))
                            .lineLimit(1)
                            .truncationMode(.head)
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(Mono.textMuted)
                    .frame(minHeight: 44)
                    .padding(.horizontal, 20)
                    .contentShape(Rectangle())
                }
                .buttonStyle(ChatButtonStyle())
                .accessibilityLabel("Back from \(state.folder)")
                .accessibilityIdentifier("folder-up")
            }
            if let problem = state.problem {
                PageNote(text: problem, again: model.load)
            } else if let entries = state.entries {
                if entries.isEmpty {
                    PageNote(text: "This folder is empty.")
                }
                ForEach(entries, id: \.path) { entry in row(entry, model) }
            } else {
                PageSpinner()
            }
        } else {
            PageNote(text: "\(machine) is no longer on this phone.")
        }
    }

    private func row(_ entry: HostFile, _ model: FilesModel) -> some View
    {
        Button { model.open(entry: entry) } label: {
            HStack(spacing: 14) {
                Image(systemName: entry.isDir ? "folder.fill" : "doc.text")
                    .font(.system(size: 17))
                    .foregroundStyle(entry.isDir ? Mono.accent : Mono.textFaint)
                    .frame(width: 26)
                Text(verbatim: entry.name)
                    .font(.body)
                    .foregroundStyle(Mono.text)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if entry.isDir {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Mono.textFaint)
                }
            }
            .opacity(entry.ignored ? 0.5 : 1)
            .padding(.horizontal, 20)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(ChatButtonStyle())
        .accessibilityLabel(entry.name)
        .accessibilityValue(entry.isDir ? "Folder" : "File")
        .accessibilityIdentifier("file-\(entry.path)")
    }
}

/// The text of one file. The model closes it, so the last one stays on screen while the sheet slides away.
struct FileSheet: View {
    @EnvironmentObject private var state: AppState
    @ObservedObject var files: Held<FilesModel, FilesState>
    @LocalState private var shown: FileView?

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: shown?.name ?? "")
                        .font(.headline)
                        .foregroundStyle(Mono.text)
                    if let folder = shown?.path.split(separator: "/").dropLast().joined(separator: "/").nonBlank {
                        Text(verbatim: folder)
                            .font(.footnote)
                            .foregroundStyle(Mono.textMuted)
                            .truncationMode(.head)
                    }
                }
                .lineLimit(1)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                CloseButton { files.model?.closeFile() }
            }
            .padding(.leading, 20)
            .padding(.trailing, 14)
            .padding(.top, 14)
            .padding(.bottom, 8)
            ScrollView {
                if let lines = shown?.lines {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(lines.enumerated()), id: \.offset) { place, line in
                            CodeLine(number: String(place + 1), text: line, color: Mono.text)
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel(line.isEmpty ? "Empty line" : line)
                        }
                    }
                    .padding(.vertical, 8)
                } else if let problem = shown?.problem {
                    PageNote(text: problem)
                } else {
                    PageSpinner()
                }
            }
        }
        .presentationBackground(Mono.surface)
        .presentationDetents([.large])
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("file-sheet")
        .onChange(of: files.value?.file, initial: true) { _, file in
            if let file { shown = file }
        }
        .onAppear { state.reading = true }
        .onDisappear { state.reading = false }
        .modifier(PhoneMessages(visible: true, coversChat: true))
    }
}
