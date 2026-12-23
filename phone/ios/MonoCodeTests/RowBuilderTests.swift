import MonoCore
import XCTest
@testable import MonoCode

nonisolated final class RowBuilderTests: XCTestCase {
    private let builder = RowBuilder()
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
                               modelSettings: [:], busy: false, pendingQuestion: nil, context: nil)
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
        XCTAssertEqual(decided.rows["a"]?.content, .tool(ToolRow(title: "test", detail: nil, status: nil, decision: "allow")))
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
