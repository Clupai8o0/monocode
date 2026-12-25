import MonoCore
import SwiftUI

/// The changed files, each with its lines folded out below it. For inside a lazy stack.
struct ChangesRows: View {
    @ObservedObject var changes: Held<ChangesModel, ChangesState>
    let machine: String

    var body: some View {
        if let state = changes.value, let index = state.index {
            if let problem = state.problem {
                PageNote(text: problem, again: changes.model?.load)
            } else if index.files.isEmpty {
                PageNote(text: nothing(state))
            }
            ForEach(rows(index.files, open: state.open)) { row in
                switch row.part {
                case .file(let file, let open):
                    FileRow(file: file, open: open) { changes.model?.fold(path: file.relative) }
                case .line(let line, let edges):
                    PatchRow(line: line, edges: edges)
                case .note(let text):
                    Text(verbatim: text)
                        .font(.footnote)
                        .foregroundStyle(Mono.textMuted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 20)
                        .padding(.vertical, 12)
                        .background(Mono.surface)
                case .loading:
                    Spinner(size: 16)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .background(Mono.surface)
                        .accessibilityElement()
                        .accessibilityLabel("Loading the changes")
                }
            }
        } else if let problem = changes.value?.problem {
            PageNote(text: problem, again: changes.model?.load)
        } else if changes.model == nil {
            PageNote(text: "\(machine) is no longer on this phone.")
        } else {
            PageSpinner()
        }
    }

    private func nothing(_ state: ChangesState) -> String
    {
        state.isRepository ? "Nothing left to commit." : "This folder isn't kept in Git, so it has no list of changes."
    }

    private struct Row: Identifiable {
        struct ID: Hashable {
            let path: String
            let place: Int
        }

        enum Part {
            case file(GitFile, open: Bool)
            case line(PatchLine, Edge.Set)
            case note(String)
            case loading
        }

        let id: ID
        let part: Part
    }

    // One flat list: a lazy stack then only makes the lines that are on screen.
    private func rows(_ files: [GitFile], open: [String: PatchView]) -> [Row]
    {
        var rows: [Row] = []
        for file in files {
            let path = file.relative
            let view = open[path]
            rows.append(Row(id: .init(path: path, place: -1), part: .file(file, open: view != nil)))
            guard let view else { continue }
            if view.loading {
                rows.append(Row(id: .init(path: path, place: -2), part: .loading))
            }
            let lines = view.lines
            for (place, line) in lines.enumerated() {
                var edges: Edge.Set = []
                if place == 0 { edges.insert(.top) }
                if place == lines.count - 1 { edges.insert(.bottom) }
                rows.append(Row(id: .init(path: path, place: place), part: .line(line, edges)))
            }
            if let note = view.note {
                rows.append(Row(id: .init(path: path, place: -3), part: .note(note)))
            }
        }
        return rows
    }
}

private struct FileRow: View {
    let file: GitFile
    let open: Bool
    let fold: () -> Void

    private var word: String? {
        switch file.status {
        case "added", "untracked": "New"
        case "deleted": "Deleted"
        default: nil
        }
    }

    var body: some View {
        let detail = [word, file.folder.nonBlank].compactMap { $0 }.joined(separator: " · ")
        Button(action: fold) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: file.name)
                        .font(.headline)
                        .foregroundStyle(Mono.text)
                        .lineLimit(2)
                    if !detail.isEmpty {
                        Text(verbatim: detail)
                            .font(.footnote)
                            .foregroundStyle(Mono.textMuted)
                            .lineLimit(1)
                            .truncationMode(.head)
                    }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                HStack(spacing: 7) {
                    if file.additions > 0 {
                        Text(verbatim: "+\(file.additions)").foregroundStyle(Mono.success)
                    }
                    if file.deletions > 0 {
                        Text(verbatim: "−\(file.deletions)").foregroundStyle(Mono.error)
                    }
                }
                .font(.subheadline.monospacedDigit())
                .lineLimit(1)
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Mono.textFaint)
                    .rotationEffect(.degrees(open ? 90 : 0))
            }
        }
        .buttonStyle(ChatRowStyle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(file.name)
        .accessibilityValue([detail, "\(file.additions) added, \(file.deletions) removed", open ? "Open" : "Closed"]
            .filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("change-\(file.relative)")
    }
}

private struct PatchRow: View {
    let line: PatchLine
    let edges: Edge.Set

    private static let added = Color(red: 0.106, green: 0.227, blue: 0.192)
    private static let addedText = Color(red: 0.647, green: 0.910, blue: 0.796)
    private static let removed = Color(red: 0.263, green: 0.141, blue: 0.173)
    private static let removedText = Color(red: 0.965, green: 0.745, blue: 0.776)

    var body: some View {
        CodeLine(number: line.mark == .gap ? "⋯" : String(line.number), text: line.text, color: color)
            .background(fill)
            .padding(edges, 8)
            .background(Mono.surface)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(spoken)
    }

    private var color: SwiftUI.Color {
        switch line.mark {
        case .added: Self.addedText
        case .removed: Self.removedText
        case .same, .gap: Mono.textMuted
        }
    }

    private var fill: SwiftUI.Color {
        switch line.mark {
        case .added: Self.added
        case .removed: Self.removed
        case .same, .gap: .clear
        }
    }

    private var spoken: String {
        switch line.mark {
        case .added: "Added, line \(line.number): \(line.text)"
        case .removed: "Removed, line \(line.number): \(line.text)"
        case .same: "Line \(line.number): \(line.text)"
        case .gap: "Lines left out"
        }
    }
}

/// What the changes need next, one step at a time: a commit, a push, then a pull request.
struct ChangesDock: View {
    @Environment(\.openURL) private var openURL
    @ObservedObject var changes: Held<ChangesModel, ChangesState>
    @ObservedObject var message: CommitMessage
    // The next step takes the place of the one before it, right under the finger.
    @LocalState private var taps = AnswerGuard()

    var body: some View {
        if let state = changes.value, let index = state.index, let model = changes.model,
           state.next != nil || state.busy != nil || state.error != nil || state.pullRequest != nil {
            VStack(alignment: .leading, spacing: 8) {
                if let error = state.error {
                    Text(verbatim: error)
                        .font(.subheadline)
                        .foregroundStyle(Mono.error)
                        .lineLimit(8)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 6)
                        .padding(.top, 4)
                        .accessibilityIdentifier("changes-error")
                }
                step(state, index, model)
            }
            .padding(10)
            .background(Mono.surface, in: .mono(Mono.radiusCard))
            .padding(.horizontal, 12)
            .padding(.top, 20)
            .padding(.bottom, 4)
            .background { FloorFade() }
            .onChange(of: state.busy ?? state.next, initial: true) { _, _ in taps.moved() }
        }
    }

    @ViewBuilder private func step(_ state: ChangesState, _ index: GitIndex, _ model: ChangesModel) -> some View
    {
        switch state.busy ?? state.next {
        case .commit:
            let count = index.files.count
            MessageField(delegate: message, text: message.text, identifier: "commit-message", label: "What changed",
                         lines: 4, editable: state.busy == nil,
                         insets: UIEdgeInsets(top: 10, left: 8, bottom: 10, right: 8)) { message.field = $0 }
                .overlay(alignment: .topLeading) {
                    if message.text.isEmpty {
                        MessagePlaceholder(text: "What changed?", font: .body)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 10)
                    }
                }
            StepButton(title: count == 1 ? "Commit 1 file" : "Commit \(count) files", busy: state.busy == nil ? nil : "Committing") {
                guard taps.settled else { return }
                message.field?.resignFirstResponder()
                model.commit()
            }
            .disabled(message.text.nonBlank == nil)
            .accessibilityIdentifier("commit")
        case .push:
            StepButton(title: "Push", detail: ahead(index), busy: state.busy == nil ? nil : "Pushing") {
                if taps.settled { model.push() }
            }
                .accessibilityIdentifier("push")
        case .pullRequest:
            StepButton(title: "Open a pull request",
                       detail: index.branch.map { "\($0) into \(shortBranch(index.defaultBranch))" },
                       busy: state.busy == nil ? nil : "Opening it") {
                if taps.settled { model.openPullRequest() }
            }
                .accessibilityIdentifier("pull-request")
        case nil:
            if let address = state.pullRequest.flatMap(URL.init(string:)) {
                Button {
                    if taps.settled { openURL(address) }
                } label: {
                    Label("See the pull request", systemImage: "arrow.up.right")
                        .font(.headline)
                        .foregroundStyle(Mono.text)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .background(Mono.surfaceRaised, in: .mono(Mono.radiusField))
                }
                .buttonStyle(ChatButtonStyle())
                .accessibilityRemoveTraits(.isButton)
                .accessibilityAddTraits(.isLink)
                .accessibilityIdentifier("see-pull-request")
            }
        }
    }

    private func ahead(_ index: GitIndex) -> String?
    {
        guard let branch = index.branch else { return nil }
        let count = index.ahead > 0 ? index.ahead : index.aheadOfDefault
        return count == 0 ? branch : count == 1 ? "1 commit on \(branch)" : "\(count) commits on \(branch)"
    }

    private func shortBranch(_ name: String?) -> String
    {
        name?.lastPathComponent ?? "the main branch"
    }
}

/// The one step that comes next. While it runs it says so in its own place.
private struct StepButton: View {
    @Environment(\.isEnabled) private var enabled
    let title: String
    var detail: String?
    let busy: String?
    let action: () -> Void

    var body: some View {
        if let busy {
            HStack(spacing: 10) {
                Spinner(size: 16)
                Text(verbatim: busy)
                    .font(.headline)
                    .foregroundStyle(Mono.textMuted)
            }
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(Mono.surfaceRaised, in: .mono(Mono.radiusField))
            .accessibilityElement(children: .combine)
        } else {
            CardButton(title: title, detail: detail, main: enabled, action: action)
                .opacity(enabled ? 1 : 0.6)
        }
    }
}

/// What was written for a commit stays with its folder, and how a step went is told, also while the page shows another
/// part or the dock is away.
struct CommitKeeper: ViewModifier {
    @ObservedObject var changes: Held<ChangesModel, ChangesState>
    let message: CommitMessage

    func body(content: Content) -> some View
    {
        content
            .onAppear { message.follow(changes.model) }
            .onChange(of: changes.value?.commits) { _, _ in message.follow(changes.model) }
            .onChange(of: changes.value?.busy) { before, busy in
                guard before != nil, busy == nil else { return }
                let error = changes.value?.error
                UINotificationFeedbackGenerator().notificationOccurred(error == nil ? .success : .error)
                if let error { AccessibilityNotification.Announcement(error).post() }
            }
    }
}

final class CommitMessage: NSObject, ObservableObject, UITextViewDelegate {
    weak var field: UITextView?
    @Published private(set) var text = ""
    private var model: ChangesModel?

    func textViewDidChange(_ textView: UITextView)
    {
        text = textView.text
        textView.accessibilityValue = text
        model?.message = text
    }

    /// Shows what the folder has now.
    func follow(_ model: ChangesModel?)
    {
        self.model = model
        let kept = model?.message ?? ""
        guard kept != text else { return }
        text = kept
        if let field { ComposerText.set(kept, in: field, style: .body) }
    }
}
