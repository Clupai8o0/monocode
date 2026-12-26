import MonoCore
import Foundation
import QuartzCore

// Kotlin's HostSession, its list and the contained data classes are immutable
// snapshots. No PhoneModel or mutable flow crosses this boundary.
nonisolated struct SessionInput: @unchecked Sendable {
    let session: HostSession
}

nonisolated struct ApprovalRow: Equatable, Sendable {
    let runID: String?
    let requestID: Int32
    let title: String
    let detail: String?
}

nonisolated struct ToolRow: Equatable, Sendable {
    enum Status: String, Sendable {
        case completed, failed, running
    }

    let title: String
    let detail: String?
    let kind: String?
    let suffix: String
    let status: Status
    let spoken: String

    init(title: String, detail: String?, kind: String?, status: String?, decision: String?)
    {
        self.title = title
        self.detail = detail
        self.kind = kind
        suffix = switch decision {
        case "allow": " · allowed"
        case "deny": " · denied"
        case "cancelled": " · cancelled"
        default: ""
        }
        switch status {
        case "completed": self.status = .completed
        case "failed": self.status = .failed
        case "pending", "in_progress": self.status = .running
        default:
            self.status = switch decision {
            case "allow": .completed
            case "deny", "cancelled": .failed
            default: .running
            }
        }
        spoken = "\(title)\(suffix), \(self.status.rawValue)"
    }
}

nonisolated struct ChatRow: Equatable, Sendable {
    enum Content: Equatable, Sendable {
        case user(String, draft: Bool)
        case markdown(MarkdownPiece)
        case reasoning(String?)
        case approval(ApprovalRow)
        case tool(ToolRow)
        case system(String, error: Bool)
        case muted(String)
    }

    let id: String
    let spacing: CGFloat
    let content: Content

    /// It waits for a yes or a no.
    var asks: Bool {
        if case .approval = content { true } else { false }
    }
}

nonisolated struct RowUpdate: Sendable {
    let ids: [String]
    // With stable IDs, only replacements need to cross to the collection.
    let rows: [String: ChatRow]
    let changed: [String]
    let sameIDs: Bool
    let hasEarlier: Bool
    let reusedBlocks: Int
}

actor RowBuilder {
    private struct Entry {
        let block: Block
        let runID: String?
        let pieces: [MarkdownPiece]
        let rows: [ChatRow]
    }

    private var cache: [String: Entry] = [:]
    private var previousIDs: [String] = []
    private var previousFonts: RowFonts?
    private var previous: HostSession?

    func build(_ input: SessionInput, fonts: RowFonts, tailOnly: Bool) -> RowUpdate
    {
        #if DEBUG || SPEED_LOG
        let began = CACurrentMediaTime()
        defer { Speed.elapsed("build", since: began) }
        #endif
        if !tailOnly, previousFonts == fonts, let previous,
           let blocks = input.session.changedBlocks(previous: previous),
           let patch = replace(blocks, runID: input.session.runId) {
            self.previous = input.session
            return patch
        }
        let blocks = input.session.blocks
        let runID = input.session.runId
        let start = tailOnly ? max(0, blocks.count - 40) : 0
        var next = [String: Entry](minimumCapacity: blocks.count - start)
        var rows = [String: ChatRow](minimumCapacity: blocks.count - start)
        var ids: [String] = []
        var changed: [String] = []
        var reused = 0
        var unique = true
        for block in blocks[start...] {
            if Task.isCancelled { break }
            let id = block.id
            guard !block.internal else { continue }
            guard next[id] == nil else {
                unique = false
                continue
            }
            let old = cache[id]
            let approvalRun = block.approval != nil && block.approval?.decided == nil ? runID : nil
            let entry: Entry
            let sameFont = previousFonts == fonts || block.role != "assistant"
            if let old, old.runID == approvalRun, sameFont, old.block === block || old.block == block {
                entry = old
                reused += 1
            } else {
                entry = makeEntry(block, id: id, runID: approvalRun, fonts: fonts, old: sameFont ? old : nil)
                if let old {
                    for (before, after) in zip(old.rows, entry.rows) where before.id == after.id && before != after {
                        changed.append(after.id)
                    }
                }
            }
            next[id] = entry
            for row in entry.rows {
                guard rows[row.id] == nil else {
                    unique = false
                    continue
                }
                ids.append(row.id)
                rows[row.id] = row
            }
        }
        let sameIDs = ids == previousIDs
        previousIDs = ids
        previousFonts = fonts
        previous = unique && start == 0 ? input.session : nil
        cache = next
        return RowUpdate(ids: ids, rows: rows, changed: changed, sameIDs: sameIDs,
                         hasEarlier: start > 0, reusedBlocks: reused)
    }

    private func replace(_ blocks: [Block], runID: String?) -> RowUpdate?
    {
        guard let fonts = previousFonts else { return nil }
        var entries: [String: Entry] = [:]
        var rows: [String: ChatRow] = [:]
        var changed: [String] = []
        for block in blocks {
            let id = block.id
            guard let old = cache[id] else { return nil }
            let approvalRun = block.approval != nil && block.approval?.decided == nil ? runID : nil
            let entry = makeEntry(block, id: id, runID: approvalRun, fonts: fonts, old: old)
            guard old.rows.count == entry.rows.count else { return nil }
            for (before, after) in zip(old.rows, entry.rows) {
                guard before.id == after.id else { return nil }
                if before != after {
                    changed.append(after.id)
                    rows[after.id] = after
                }
            }
            entries[id] = entry
        }
        // Commit only after every row matched. A fallback needs the original cache.
        for (id, entry) in entries { cache[id] = entry }
        return RowUpdate(ids: previousIDs, rows: rows, changed: changed, sameIDs: true,
                         hasEarlier: false, reusedBlocks: cache.count - entries.count)
    }

    private func makeEntry(_ block: Block, id: String, runID: String?, fonts: RowFonts, old: Entry?) -> Entry
    {
        if block.role == "assistant" {
            let pieces: [MarkdownPiece]
            if let old, old.block.role == "assistant", old.block.text == block.text {
                pieces = old.pieces
            } else {
                pieces = MarkdownPiece.parse(block.text, fonts: fonts, blockID: id)
            }
            var visible = pieces
            if block.streaming {
                if visible.isEmpty {
                    visible.append(MarkdownPiece(kind: .cursor, text: "", label: ""))
                }
                visible[visible.count - 1].addCursor()
            }
            let rows = visible.enumerated().map { index, piece in
                var piece = piece
                if case .task = piece.kind { piece.taskStreaming = block.streaming }
                var spacing: CGFloat = index == 0 ? 12 : 8
                if case .heading = piece.kind { spacing = 12 }
                return ChatRow(id: "\(id)#\(index)", spacing: spacing, content: .markdown(piece))
            }
            return Entry(block: block, runID: nil, pieces: pieces, rows: rows)
        }

        let content: ChatRow.Content?
        switch block.role {
        case "user":
            content = .user(block.text, draft: block.draft)
        case "system":
            content = .system(block.text, error: block.notice == "error")
        case "reasoning":
            content = .reasoning(block.text.nonBlank)
        case "approval", "tool":
            let title = block.tool?.title?.nonBlank ?? block.text
            let detail = block.tool?.detail?.nonBlank
            if let approval = block.approval, approval.decided == nil {
                // Claude's detail for a command is the command again, as "Bash: npm test".
                let again = detail == title || detail == "Bash: \(title)"
                content = .approval(ApprovalRow(runID: runID, requestID: approval.requestId, title: title,
                                                detail: again ? nil : detail))
            } else {
                content = .tool(ToolRow(title: title, detail: detail, kind: block.tool?.kind,
                                        status: block.tool?.status, decision: block.approval?.decided))
            }
        default:
            content = block.text.nonBlank.map(ChatRow.Content.muted)
        }
        let rows = content.map { [ChatRow(id: id, spacing: 12, content: $0)] } ?? []
        return Entry(block: block, runID: runID, pieces: [], rows: rows)
    }
}
