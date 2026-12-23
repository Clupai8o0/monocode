import SwiftUI
import UIKit
import XCTest
@testable import MonoCode

// Supply measurements explicitly so UIKit cannot replace them with the
// intrinsic height of an empty test cell.
private final class TestRow: UICollectionViewCell {
    override func preferredLayoutAttributesFitting(_ attributes: UICollectionViewLayoutAttributes)
        -> UICollectionViewLayoutAttributes
    {
        attributes
    }
}

private final class LayoutFixture {
    let layout = TranscriptLayout()
    let view: UICollectionView
    let source: UICollectionViewDiffableDataSource<Int, String>

    init(_ ids: [String])
    {
        view = UICollectionView(frame: CGRect(x: 0, y: 0, width: 320, height: 120), collectionViewLayout: layout)
        view.contentInsetAdjustmentBehavior = .never
        view.register(TestRow.self, forCellWithReuseIdentifier: "row")
        source = UICollectionViewDiffableDataSource<Int, String>(collectionView: view) { view, index, _ in
            view.dequeueReusableCell(withReuseIdentifier: "row", for: index)
        }
        apply(ids)
    }

    func apply(_ ids: [String], reload: Bool = true)
    {
        var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
        snapshot.appendSections([0])
        snapshot.appendItems(ids)
        layout.setIDs(ids)
        if reload {
            source.applySnapshotUsingReloadData(snapshot)
        } else {
            source.apply(snapshot, animatingDifferences: false)
        }
        view.layoutIfNeeded()
    }

    func row(_ item: Int) throws -> UICollectionViewLayoutAttributes
    {
        try XCTUnwrap(layout.layoutAttributesForItem(at: IndexPath(item: item, section: 0)))
    }

    func items(_ y: CGFloat, _ height: CGFloat) -> [Int]
    {
        let rect = CGRect(x: 0, y: y, width: view.bounds.width, height: height)
        return layout.layoutAttributesForElements(in: rect)?.map { $0.indexPath.item } ?? []
    }

    @discardableResult
    func resize(_ item: Int, to height: CGFloat) throws -> CGPoint
    {
        let original = try row(item)
        let preferred = try row(item)
        preferred.size.height = height
        XCTAssertTrue(layout.shouldInvalidateLayout(forPreferredLayoutAttributes: preferred,
                                                     withOriginalAttributes: original))
        let context = layout.invalidationContext(forPreferredLayoutAttributes: preferred, withOriginalAttributes: original)
        layout.invalidateLayout(with: context)
        view.layoutIfNeeded()
        return context.contentOffsetAdjustment
    }
}

nonisolated final class TranscriptLayoutTests: XCTestCase {
    @MainActor func testMiddleAndLastRowHeights() throws
    {
        let list = LayoutFixture(["a", "b", "c", "d"])
        XCTAssertEqual(list.layout.collectionViewContentSize, CGSize(width: 320, height: 252))
        try list.resize(1, to: 95)
        XCTAssertEqual(try list.row(1).frame, CGRect(x: 0, y: 60, width: 320, height: 95))
        XCTAssertEqual(try list.row(2).frame.minY, 155)
        XCTAssertEqual(try list.row(3).frame.minY, 215)
        XCTAssertEqual(list.layout.collectionViewContentSize.height, 287)
        try list.resize(3, to: 28)
        XCTAssertEqual(try list.row(3).frame.minY, 215)
        XCTAssertEqual(list.layout.collectionViewContentSize.height, 255)
    }

    @MainActor func testRectIncludesOnlyIntersectingRows() throws
    {
        let list = LayoutFixture(["a", "b", "c", "d"])
        try list.resize(1, to: 90)
        XCTAssertEqual(list.items(-20, 20), [])
        XCTAssertEqual(list.items(-20, 21), [0])
        XCTAssertEqual(list.items(0, 60), [0])
        XCTAssertEqual(list.items(60, 90), [1])
        XCTAssertEqual(list.items(149, 2), [1, 2])
        XCTAssertEqual(list.items(269, 20), [3])
        XCTAssertEqual(list.items(270, 12), [])
        XCTAssertEqual(list.items(300, 20), [])
        XCTAssertEqual(list.items(15, 0), [])
        XCTAssertEqual(list.items(0, 300), [0, 1, 2, 3])
    }

    @MainActor func testMeasurementsFollowIDsThroughPrependAndAppend() throws
    {
        let list = LayoutFixture(["c", "d"])
        try list.resize(0, to: 34)
        try list.resize(1, to: 81)
        list.apply(["a", "b", "c", "d"])
        XCTAssertEqual(try list.row(2).frame, CGRect(x: 0, y: 120, width: 320, height: 34))
        XCTAssertEqual(try list.row(3).frame.height, 81)
        list.apply(["a", "b", "c", "d", "e"], reload: false)
        XCTAssertEqual(try list.row(4).frame, CGRect(x: 0, y: 235, width: 320, height: 60))
        XCTAssertEqual(list.layout.collectionViewContentSize.height, 307)
    }

    @MainActor func testShortTailStaysHiddenUntilFullSnapshotFollowsTheEnd()
    {
        let transcript = TranscriptView(replies: ReplyStatus())
        transcript.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        func display(_ range: Range<Int>, partial: Bool)
        {
            let ids = range.map(String.init)
            let rows = Dictionary(uniqueKeysWithValues: ids.map { id in
                (id, ChatRow(id: id, spacing: 8, content: .system("Line " + id, error: false)))
            })
            let update = RowUpdate(ids: ids, rows: rows, changed: [], sameIDs: false, hasEarlier: partial, reusedBlocks: 0)
            transcript.display(update, tap: nil, speed: nil)
        }
        display(39..<40, partial: true)
        XCTAssertEqual(transcript.alpha, 0)
        display(0..<40, partial: false)
        XCTAssertEqual(transcript.alpha, 1)
        XCTAssertGreaterThan(transcript.contentOffset.y, 0)
        XCTAssertEqual(transcript.bounds.maxY, transcript.contentSize.height, accuracy: 0.5)
    }

    @MainActor func testReadingOffsetFollowsOnlyChangesAboveViewport() throws
    {
        let list = LayoutFixture(["a", "b", "c", "d", "e", "f"])
        list.view.contentOffset.y = 130
        list.view.layoutIfNeeded()
        let y = try list.row(3).frame.minY - list.view.contentOffset.y
        XCTAssertEqual(try list.resize(0, to: 85).y, 25)
        XCTAssertEqual(try list.row(3).frame.minY - list.view.contentOffset.y, y, accuracy: 0.5)
        XCTAssertEqual(try list.resize(2, to: 55).y, -5)
        XCTAssertEqual(try list.resize(3, to: 90), .zero)
        list.layout.isReading = { false }
        XCTAssertEqual(try list.resize(0, to: 95), .zero)
    }

    @MainActor func testRowAcrossTheTopKeepsTheEdgeBeingRead() throws
    {
        let list = LayoutFixture(["a", "b", "c", "d", "e", "f"])
        list.view.contentOffset.y = 90
        list.view.layoutIfNeeded()
        // First met on the way up: only its bottom half shows, so that stays.
        XCTAssertEqual(try list.resize(1, to: 200).y, 140)
        XCTAssertEqual(try list.row(2).frame.minY - list.view.contentOffset.y, 30, accuracy: 0.5)
        // Already read, now growing at its end: the text at the top stays.
        XCTAssertEqual(try list.resize(1, to: 260), .zero)
        XCTAssertEqual(try list.resize(1, to: 240), .zero)
        // A new text size makes every height an estimate again.
        list.layout.forgetMeasurements()
        XCTAssertEqual(try list.resize(1, to: 300).y, 60)
        // So does a new width. A height that comes back the same still counts.
        list.view.bounds.size.width = 400
        list.view.layoutIfNeeded()
        let same = try list.row(1)
        XCTAssertFalse(list.layout.shouldInvalidateLayout(forPreferredLayoutAttributes: same,
                                                          withOriginalAttributes: same))
        XCTAssertEqual(try list.resize(1, to: 310), .zero)
    }

    @MainActor func testUpdatesThroughUIKitKeepHeightsWithTheirRows() throws
    {
        let list = LayoutFixture(["a", "b", "c"])
        try list.resize(1, to: 100)
        func check(_ ids: [String], _ heights: [CGFloat]) throws
        {
            list.apply(ids, reload: false)
            XCTAssertEqual(try ids.indices.map { try list.row($0).frame.height }, heights)
            XCTAssertEqual(list.layout.collectionViewContentSize.height, heights.reduce(12, +))
            XCTAssertEqual(list.view.numberOfItems(inSection: 0), ids.count)
        }
        try check(["b", "x", "c"], [100, 60, 60])
        try check(["x", "b"], [60, 100])
        try check(["x", "b", "y", "z", "w"], [60, 100, 60, 60, 60])
        list.view.contentOffset.y = 200
        list.view.layoutIfNeeded()
        try check(["b"], [100])
    }

    @MainActor func testMeasurementsInOnePassUseOriginalTops() throws
    {
        let list = LayoutFixture(["a", "b", "c", "d", "e"])
        list.view.contentOffset.y = 100
        list.view.layoutIfNeeded()
        let originals = try [list.row(0), list.row(1)]
        let preferred = try [list.row(0), list.row(1)]
        preferred[0].frame.size.height += 60
        preferred[1].frame.size.height += 25
        var adjustment: CGFloat = 0
        for (old, new) in zip(originals, preferred) {
            let context = list.layout.invalidationContext(forPreferredLayoutAttributes: new, withOriginalAttributes: old)
            adjustment += context.contentOffsetAdjustment.y
        }
        XCTAssertEqual(adjustment, 85)
    }

    @MainActor func testHostedCellWrapsAtTheProposedWidth()
    {
        let cell = TranscriptCell(frame: CGRect(x: 0, y: 0, width: 320, height: 60))
        cell.contentConfiguration = UIHostingConfiguration {
            Text(verbatim: String(repeating: "Another line of text. ", count: 12))
                .fixedSize(horizontal: false, vertical: true)
        }
        .margins(.all, 0)
        let proposed = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: 0, section: 0))
        proposed.frame = CGRect(x: 0, y: 20, width: 320, height: 60)
        let wide = cell.preferredLayoutAttributesFitting(proposed)
        proposed.frame.size.width = 160
        let narrow = cell.preferredLayoutAttributesFitting(proposed)
        XCTAssertEqual(wide.frame.width, 320)
        XCTAssertEqual(narrow.frame.width, 160)
        XCTAssertEqual(narrow.frame.minY, 20)
        XCTAssertEqual(proposed.frame.height, 60)
        XCTAssertGreaterThan(wide.frame.height, 0)
        XCTAssertGreaterThan(narrow.frame.height, wide.frame.height)
    }

    @MainActor func testWidthAndMeasurementTolerance() throws
    {
        let list = LayoutFixture(["a", "b"])
        let original = try list.row(0)
        let preferred = try list.row(0)
        preferred.size.height += 0.49
        XCTAssertFalse(list.layout.shouldInvalidateLayout(forPreferredLayoutAttributes: preferred,
                                                          withOriginalAttributes: original))
        try list.resize(0, to: 60.5)
        var bounds = list.view.bounds
        bounds.origin.y += 15
        XCTAssertFalse(list.layout.shouldInvalidateLayout(forBoundsChange: bounds))
        bounds.size.width = 400
        XCTAssertTrue(list.layout.shouldInvalidateLayout(forBoundsChange: bounds))
        list.view.bounds = bounds
        list.view.layoutIfNeeded()
        XCTAssertEqual(try list.row(0).frame, CGRect(x: 0, y: 0, width: 400, height: 60.5))
        try list.resize(0, to: 40)
        XCTAssertEqual(try list.row(1).frame.minY, 40)
    }

    @MainActor func testEmptyAndPendingSnapshot() throws
    {
        let list = LayoutFixture([])
        XCTAssertEqual(list.items(0, 400), [])
        XCTAssertNil(list.layout.layoutAttributesForItem(at: IndexPath(item: 0, section: 0)))
        list.layout.setIDs(["a", "b"])
        list.layout.prepare()
        XCTAssertEqual(list.items(0, 400), [])
        list.apply(["a", "b"])
        list.layout.setIDs(["a"])
        list.layout.prepare()
        XCTAssertNil(list.layout.layoutAttributesForItem(at: IndexPath(item: 2, section: 0)))
        XCTAssertNil(list.layout.layoutAttributesForItem(at: IndexPath(item: 0, section: 1)))
        list.apply([])
        XCTAssertEqual(list.items(0, 400), [])
        XCTAssertEqual(list.layout.collectionViewContentSize.height, 12)
    }

    #if DEBUG
    @MainActor func testStreamingTouchesOnlyTheFinalBoundary() throws
    {
        let list = LayoutFixture((0..<3_000).map(String.init))
        let before = list.layout.boundaryWrites
        for i in 1...1_000 {
            try list.resize(2_999, to: CGFloat(60 + i))
        }
        XCTAssertEqual(list.layout.boundaryWrites - before, 1_000)
        XCTAssertEqual(try list.row(2_998).frame.maxY, 2_999 * 60)
        XCTAssertEqual(list.layout.collectionViewContentSize.height, 181_012)
    }
    #endif
}
