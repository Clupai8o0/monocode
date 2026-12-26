import XCTest
import SwiftUI
@testable import MonoCode

nonisolated final class MarkdownTests: XCTestCase {
    @MainActor private func parse(_ text: String) -> [MarkdownPiece]
    {
        MarkdownPiece.parse(text, fonts: RowFonts(category: .large))
    }

    @MainActor func testHeadingsParagraphsAndQuote()
    {
        let rows = parse("# Title\n## Sub **bold**\n### Three ###\nOne\nTwo\n\nNext\n> first line\n> second *line*")
        XCTAssertEqual(rows.map(\.kind), [.heading(1), .heading(2), .heading(3), .paragraph, .paragraph, .quote])
        XCTAssertEqual(rows.map(\.label), ["Title", "Sub bold", "Three", "One\nTwo", "Next", "first line\nsecond line"])
    }

    @MainActor func testListDepthAndNumbering()
    {
        let rows = parse("- first\n  - nested\n    * deep\n+ sibling\n1. one\n2. two\n10. ten")
        XCTAssertEqual(rows.map(\.kind), [
            .list(marker: "•", depth: 0), .list(marker: "•", depth: 1), .list(marker: "•", depth: 2),
            .list(marker: "•", depth: 0), .list(marker: "1.", depth: 0), .list(marker: "2.", depth: 0),
            .list(marker: "10.", depth: 0)
        ])
    }

    @MainActor func testFencesPreserveNewlinesAndUnfinishedCode()
    {
        let rows = parse("~~~kotlin\nval x = 1 * 2\nprintln(x)\n~~~\nHere is code:\n~~~sh\necho hello\n")
        XCTAssertEqual(rows.map(\.kind), [.code(language: "kotlin"), .paragraph, .code(language: "sh")])
        XCTAssertEqual(rows.map(\.label), ["val x = 1 * 2\nprintln(x)", "Here is code:", "echo hello\n"])
    }

    @MainActor func testTaskUsesTheBlockAndPieceIndexAndKeepsLinks() throws
    {
        let source = "- **Ship?**\n  1. [X] Now (recommended): see [review](https://example.com)\n  - [ ] Wait"
        let rows = MarkdownPiece.parse(source, fonts: RowFonts(category: .large), blockID: "reply")
        let choice = try XCTUnwrap(rows.dropFirst().first)
        XCTAssertEqual(choice.kind, .task(depth: 1, checked: true, pick: "Ship? Now: see review",
                                          key: "reply#1 Ship? Now: see review"))
        XCTAssertEqual(choice.label, "Now (recommended): see review")
        XCTAssertEqual(choice.text.runs.compactMap(\.link).map(\.absoluteString), ["https://example.com"])
        XCTAssertEqual(rows.last?.kind, .task(depth: 1, checked: false, pick: "Ship? Wait", key: "reply#2 Ship? Wait"))
    }

    @MainActor func testLongCodeKeepsEveryLineAndOnlyItsTailChanges()
    {
        let lines = (1...95).map { $0 % 7 == 0 ? "" : "line \($0)" }
        let code = lines.joined(separator: "\n")
        let chunks = MarkdownPiece.codeChunks(code)
        XCTAssertEqual(chunks.count, 3)
        XCTAssertEqual(chunks.joined(separator: "\n"), code)
        XCTAssertEqual(MarkdownPiece.codeChunks(code + "\nnext").prefix(2), chunks.prefix(2))
        XCTAssertEqual(parse("```swift\n\(code)\n```").first?.code, chunks)
        XCTAssertEqual(MarkdownPiece.codeChunks(""), [""])
    }

    @MainActor func testInlineStylesLinksAndLiteralMarkers() throws
    {
        let text = "Use **bold**, *star*, _under_, `raw *code*`, and [Mono](https://example.com/a(b))."
        let piece = try XCTUnwrap(parse(text).first)
        XCTAssertEqual(piece.label, "Use bold, star, under,  raw *code* , and Mono.")
        let runs = piece.text.runs
        XCTAssertEqual(runs.compactMap(\.link).map(\.absoluteString), ["https://example.com/a(b)"])
        XCTAssertTrue(runs.contains { $0.backgroundColor == Mono.surfaceRaised })
        let literal = "Compute 2 * 3 * 4 and keep foo_bar_baz intact."
        XCTAssertEqual(parse(literal).first?.label, literal)
    }
}
