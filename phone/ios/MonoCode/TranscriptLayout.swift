import UIKit

// The last boundary is the bottom of the last row. Growing that row changes
// just this one value, even when the transcript has thousands of rows.
private struct TranscriptGeometry {
    private(set) var ids: [String] = []
    private var heights: [String: CGFloat] = [:]
    // Rows whose height is known at the current width and text size.
    private var measured = Set<String>()
    private var tops: [CGFloat] = [0]
    #if DEBUG
    private(set) var boundaryWrites = 0
    #endif

    var height: CGFloat { tops[ids.count] }

    mutating func replaceIDs(_ next: [String])
    {
        guard ids != next else { return }
        ids = next
        if ids.isEmpty {
            heights.removeAll()
            measured.removeAll()
        }
        tops.removeAll(keepingCapacity: true)
        tops.reserveCapacity(ids.count + 1)
        tops.append(0)
        var y: CGFloat = 0
        for id in ids {
            y += heights[id] ?? 60
            tops.append(y)
            #if DEBUG
            boundaryWrites += 1
            #endif
        }
    }

    func frame(at item: Int, width: CGFloat) -> CGRect
    {
        CGRect(x: 0, y: tops[item], width: width, height: tops[item + 1] - tops[item])
    }

    func firstRow(endingAfter y: CGFloat) -> Int
    {
        var low = 0
        var high = ids.count
        while low < high {
            let mid = (low + high) / 2
            if tops[mid + 1] <= y {
                low = mid + 1
            } else {
                high = mid
            }
        }
        return low
    }

    func isMeasured(_ item: Int) -> Bool
    {
        measured.contains(ids[item])
    }

    mutating func forgetMeasurements()
    {
        measured.removeAll()
    }

    mutating func confirm(_ item: Int)
    {
        measured.insert(ids[item])
    }

    mutating func measure(_ item: Int, height: CGFloat) -> CGFloat
    {
        confirm(item)
        let delta = height - (tops[item + 1] - tops[item])
        guard abs(delta) >= 0.5 else { return 0 }
        heights[ids[item]] = height
        for i in (item + 1)..<tops.count {
            tops[i] += delta
            #if DEBUG
            boundaryWrites += 1
            #endif
        }
        return delta
    }
}

final class TranscriptLayout: UICollectionViewLayout {
    private var geometry = TranscriptGeometry()
    private var pendingIDs: [String]?
    private var width: CGFloat = 0
    var isReading: () -> Bool = { true }

    #if DEBUG
    var boundaryWrites: Int { geometry.boundaryWrites }
    #endif

    func setIDs(_ ids: [String])
    {
        pendingIDs = ids
    }

    // The old heights stay as estimates, better than 60 for every row.
    func forgetMeasurements()
    {
        geometry.forgetMeasurements()
    }

    private var itemCount: Int {
        guard let collectionView, collectionView.numberOfSections > 0 else { return 0 }
        return collectionView.numberOfItems(inSection: 0)
    }

    override func prepare()
    {
        super.prepare()
        let next = collectionView?.bounds.width ?? 0
        if next != width {
            width = next
            geometry.forgetMeasurements()
        }
        // A batch update can ask for the old layout before applying the diff.
        if let pendingIDs, pendingIDs.count == itemCount {
            geometry.replaceIDs(pendingIDs)
            self.pendingIDs = nil
        }
    }

    override var collectionViewContentSize: CGSize {
        CGSize(width: width, height: geometry.height + 12)
    }

    override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool
    {
        newBounds.width != width
    }

    override func invalidationContext(forBoundsChange newBounds: CGRect) -> UICollectionViewLayoutInvalidationContext
    {
        let context = super.invalidationContext(forBoundsChange: newBounds)
        // Old heights still make useful estimates off screen.
        if newBounds.width != width, let collectionView {
            context.invalidateItems(at: collectionView.indexPathsForVisibleItems)
        }
        return context
    }

    override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]?
    {
        guard width > 0, !rect.isEmpty, rect.minX < width, rect.maxX > 0 else { return [] }
        let count = min(geometry.ids.count, itemCount)
        var item = geometry.firstRow(endingAfter: rect.minY)
        var attributes: [UICollectionViewLayoutAttributes] = []
        while item < count {
            let frame = geometry.frame(at: item, width: width)
            if frame.minY >= rect.maxY { break }
            let row = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: item, section: 0))
            row.frame = frame
            attributes.append(row)
            item += 1
        }
        return attributes
    }

    private func contains(_ index: IndexPath) -> Bool
    {
        index.section == 0 && geometry.ids.indices.contains(index.item) && index.item < itemCount
    }

    override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes?
    {
        guard contains(indexPath) else { return nil }
        let row = UICollectionViewLayoutAttributes(forCellWith: indexPath)
        row.frame = geometry.frame(at: indexPath.item, width: width)
        return row
    }

    override func shouldInvalidateLayout(forPreferredLayoutAttributes preferred: UICollectionViewLayoutAttributes,
                                         withOriginalAttributes original: UICollectionViewLayoutAttributes) -> Bool
    {
        let height = preferred.size.height
        guard height.isFinite, height > 0, original.size.width == width, contains(original.indexPath) else { return false }
        if abs(height - original.size.height) >= 0.5 { return true }
        geometry.confirm(original.indexPath.item)
        return false
    }

    override func invalidationContext(forPreferredLayoutAttributes preferred: UICollectionViewLayoutAttributes,
                                      withOriginalAttributes original: UICollectionViewLayoutAttributes)
        -> UICollectionViewLayoutInvalidationContext
    {
        let context = super.invalidationContext(forPreferredLayoutAttributes: preferred, withOriginalAttributes: original)
        guard shouldInvalidateLayout(forPreferredLayoutAttributes: preferred, withOriginalAttributes: original),
              let collectionView else { return context }
        let known = geometry.isMeasured(original.indexPath.item)
        let delta = geometry.measure(original.indexPath.item, height: preferred.size.height)
        context.invalidateItems(at: [original.indexPath])
        // UIKit can fit several original frames before applying their offsets.
        // Earlier measurements in the same pass have already moved our tops.
        // A row met on the way up shows its bottom edge first, so that edge stays.
        // A row already read that grows keeps its top, where the reader is.
        let edge = known ? original.frame.maxY : original.frame.minY
        if edge < collectionView.bounds.minY && isReading() {
            context.contentOffsetAdjustment.y = delta
        }
        return context
    }
}

final class TranscriptCell: UICollectionViewCell {
    override func preferredLayoutAttributesFitting(_ attributes: UICollectionViewLayoutAttributes)
        -> UICollectionViewLayoutAttributes
    {
        let size = CGSize(width: attributes.size.width, height: UIView.layoutFittingCompressedSize.height)
        let fitted = contentView.systemLayoutSizeFitting(size, withHorizontalFittingPriority: .required,
                                                        verticalFittingPriority: .fittingSizeLevel)
        let preferred = attributes.copy() as! UICollectionViewLayoutAttributes
        preferred.frame.size.height = ceil(fitted.height)
        return preferred
    }
}
