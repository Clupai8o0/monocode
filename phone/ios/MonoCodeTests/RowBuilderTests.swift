import MonoCore
import XCTest
@testable import MonoCode

nonisolated final class RowBuilderTests: XCTestCase {
    private let builder = RowBuilder()

    @MainActor func testGrowthDuringDragDoesNotCancelFollowAtRest()
    {
        var position = TranscriptPosition.following
        position.atRest(distanceToEnd: 50)
        XCTAssertEqual(position, .following)
        position = .reading
        position.atRest(distanceToEnd: 50)
        XCTAssertEqual(position, .reading)
        position.atRest(distanceToEnd: 2)
        XCTAssertEqual(position, .following)
    }

    @MainActor func testReachingTheEndFollowsEvenWhenALineArrivesBeforeRest()
    {
        var position = TranscriptPosition.reading
        position.scrolled(from: 700, to: 900, end: 1_000, dragging: false)
        XCTAssertFalse(position.stick)
        position.scrolled(from: 900, to: 1_004, end: 1_000, dragging: false)
        XCTAssertTrue(position.stick)
        position.scrolled(from: 1_004, to: 1_001, end: 1_020, dragging: false)
        position.atRest(distanceToEnd: 19)
        XCTAssertTrue(position.stick)
        position.scrolled(from: 1_020, to: 1_010, end: 1_020, dragging: true)
        XCTAssertFalse(position.stick)
        position = .fold(id: "a", y: 0, expanding: true)
        position.scrolled(from: 0, to: 1_020, end: 1_020, dragging: false)
        XCTAssertFalse(position.stick)
    }

    @MainActor func testStatusBarTapWithAndWithoutScrollableContent()
    {
        var position = TranscriptPosition.following
        position.scrollToTop(end: 0)
        XCTAssertEqual(position, .following)
        position.scrollToTop(end: 400)
        XCTAssertEqual(position, .reading)
        position.atRest(distanceToEnd: 0)
        XCTAssertEqual(position, .following)
    }

    @MainActor func testFoldHoldsHeaderAndFollowsAgainOnlyAtTheEnd()
    {
        var position = TranscriptPosition.fold(id: "row", y: 180, expanding: true)
        XCTAssertEqual(position.foldOffset(top: 500, end: 800), 320)
        XCTAssertEqual(position.foldOffset(top: 500, end: 320), 320)
        position.finishFold(distanceToEnd: 120)
        XCTAssertEqual(position, .reading)
        let collapse = TranscriptPosition.fold(id: "row", y: 180, expanding: false)
        position = collapse
        XCTAssertEqual(position.foldOffset(top: 510, end: 500), 330)
        position.finishFold(distanceToEnd: 170)
        XCTAssertEqual(position, .reading)
        position = collapse
        XCTAssertEqual(position.foldOffset(top: 510, end: 300), 300)
        position.finishFold(distanceToEnd: 0)
        XCTAssertTrue(position.stick)
    }

    @MainActor func testOneBlockChangedWithSameIDsOnlyReturnsThatRow() async
    {
        var blocks = (0..<2_000).map { block("b\($0)", "user", "hello") }
        let original = await builder.build(input(blocks), fonts: fonts, tailOnly: false)
        blocks[400] = block("b400", "user", "updated\nand taller")
        let patch = await builder.build(input(blocks), fonts: fonts, tailOnly: false)
        XCTAssertEqual(patch.ids, original.ids)
        XCTAssertTrue(patch.sameIDs)
        XCTAssertEqual(patch.reusedBlocks, 1_999)
        XCTAssertEqual(patch.changed, ["b400"])
        XCTAssertEqual(Array(patch.rows.keys), patch.changed)
        XCTAssertEqual(patch.rows["b400"]?.content, .user("updated\nand taller", draft: false))
    }
    @MainActor private var fonts: RowFonts { RowFonts(category: .large) }

    @MainActor private func block(_ id: String, _ role: String, _ text: String, streaming: Bool = false,
                       hidden: Bool = false, approval: Approval? = nil) -> Block
    {
        Block(id: id, role: role, text: text, streaming: streaming, startedAt: nil, durationMs: nil,
              tool: nil, approval: approval, notice: nil, internal: hidden, draft: false)
    }

    @MainActor private func input(_ blocks: [Block], run: String? = nil) -> SessionInput
    {
        let meta = SessionMeta(id: "s", title: "", harness: "", model: "", runtimeMode: "supervised",
                               modelSettings: [:], busy: false, pendingQuestion: nil, context: nil,
                               cwd: "", worktreeCwd: nil, worktreeRemoved: false)
        return SessionInput(session: HostSession(meta: meta, blocks: blocks, projectId: "p", revision: 1,
                                                runId: run, status: "running", updatedAt: 0, archived: false, movedTo: nil))
    }

    @MainActor func testStableIDsAndReuseByIdentityAndValue() async
    {
        let user = block("u", "user", "plain **text**")
        let first = input([user, block("a", "assistant", "A\n\nB"), block("hidden", "user", "", hidden: true),
                           block("empty", "plan", " ")])
        let original = await builder.build(first, fonts: fonts, tailOnly: false)
        XCTAssertEqual(original.ids, ["u", "a#0", "a#1"])
        XCTAssertEqual(original.rows["u"]?.content, .user("plain **text**", draft: false))
        let again = input([user, block("a", "assistant", "A\n\nB")])
        let reused = await builder.build(again, fonts: fonts, tailOnly: false)
        XCTAssertEqual(reused.reusedBlocks, 2)
        XCTAssertTrue(reused.sameIDs)
        XCTAssertEqual(reused.rows, original.rows)
        XCTAssertEqual(reused.changed, [])
    }

    @MainActor func testStreamChangesOnlyItsTailAndDropsCursorOnCompletion() async throws
    {
        func streamed(_ text: String, _ streaming: Bool = true) async -> RowUpdate
        {
            let next = input([block("a", "assistant", "First\n\n\(text)", streaming: streaming)])
            return await builder.build(next, fonts: fonts, tailOnly: false)
        }
        _ = await streamed("Se")
        let more = await streamed("Second")
        XCTAssertEqual(more.changed, ["a#1"])
        XCTAssertTrue(more.sameIDs)
        let third = await streamed("Second\n\nThird")
        XCTAssertEqual(third.changed, ["a#1"])
        XCTAssertEqual(third.ids, ["a#0", "a#1", "a#2"])
        let last = try XCTUnwrap(third.rows["a#2"])
        guard case .markdown(let md) = last.content else { return XCTFail("Missing piece") }
        XCTAssertEqual(md.label, "Third")
        XCTAssertEqual(String(md.text.characters), "Third ▍")
        let done = await streamed("Second\n\nThird", false)
        XCTAssertEqual(done.changed, ["a#2"])
    }

    @MainActor func testAllBoxesBecomeTappableWhenTheStreamEnds() async
    {
        let text = "- Ship?\n  - [ ] Today\n  - [x] Tomorrow\n\nLast paragraph"
        let pending = input([block("a", "assistant", text, streaming: true)])
        let first = await builder.build(pending, fonts: fonts, tailOnly: false)
        let done = await builder.build(input([block("a", "assistant", text)]), fonts: fonts, tailOnly: false)
        XCTAssertTrue(done.sameIDs)
        XCTAssertEqual(done.ids, first.ids)
        XCTAssertEqual(done.changed, ["a#1", "a#2", "a#3"])
        for id in ["a#1", "a#2"] {
            guard case .markdown(let before) = first.rows[id]?.content,
                  case .markdown(let after) = done.rows[id]?.content else { return XCTFail("Missing box") }
            XCTAssertEqual(before.kind, after.kind)
            XCTAssertTrue(before.taskStreaming)
            XCTAssertFalse(after.taskStreaming)
        }
    }

    @MainActor func testTailFirstThenPrepend() async
    {
        let session = input((0..<50).map { block("b\($0)", "system", "line") })
        let tail = await builder.build(session, fonts: fonts, tailOnly: true)
        XCTAssertEqual(tail.ids.count, 40)
        XCTAssertEqual(tail.ids.first, "b10")
        XCTAssertTrue(tail.hasEarlier)
        let all = await builder.build(session, fonts: fonts, tailOnly: false)
        XCTAssertEqual(all.ids.count, 50)
        XCTAssertEqual(all.reusedBlocks, 40)
        XCTAssertEqual(Array(all.ids.suffix(40)), tail.ids)
        XCTAssertTrue(all.changed.isEmpty)
    }

    @MainActor func testOnlyNewestSessionWaitsBehindInFlightBuild() throws
    {
        var waiting = Latest<SessionInput>()
        waiting.offer(input([], run: "first"))
        let inFlight = try XCTUnwrap(waiting.take())
        for n in 1...10 {
            waiting.offer(input([], run: "run-\(n)"))
        }
        XCTAssertEqual(inFlight.session.runId, "first")
        XCTAssertEqual(waiting.take()?.session.runId, "run-10")
        XCTAssertNil(waiting.take())
    }

    @MainActor func testApprovalRetainsDisplayedRunAndTurnsIntoTool() async throws
    {
        let pending = block("a", "tool", "test", approval: Approval(requestId: 3, decided: nil))
        _ = await builder.build(input([pending], run: "old"), fonts: fonts, tailOnly: false)
        let next = await builder.build(input([pending], run: "new"), fonts: fonts, tailOnly: false)
        XCTAssertEqual(next.changed, ["a"])
        let card = try XCTUnwrap(next.rows["a"])
        XCTAssertEqual(card.content, .approval(ApprovalRow(runID: "new", requestID: 3, title: "test", detail: nil)))
        let allowed = block("a", "tool", "test", approval: Approval(requestId: 3, decided: "allow"))
        let decided = await builder.build(input([allowed]), fonts: fonts, tailOnly: false)
        XCTAssertEqual(decided.changed, ["a"])
        XCTAssertEqual(decided.rows["a"]?.content, .tool(ToolRow(title: "test", detail: nil, kind: nil, status: nil, decision: "allow")))
    }

    @MainActor func testStandaloneCursorForEmptyAndCode() async
    {
        for source in ["", "~~~sh\necho hello\n"] {
            let value = input([block("c", "assistant", source, streaming: true)])
            let rows = await builder.build(value, fonts: fonts, tailOnly: false)
            guard case .markdown(let md) = rows.rows["c#0"]?.content else { return XCTFail("Missing cursor") }
            XCTAssertTrue(md.separateCursor)
            XCTAssertFalse(md.label.contains("▍"))
        }
    }
}
