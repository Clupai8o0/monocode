import MonoCore
import SwiftUI

struct Transcript: UIViewRepresentable {
    let feed: TranscriptFeed
    let approve: (ApprovalRow, Decision) -> Void

    func makeCoordinator() -> TranscriptFeed
    {
        feed
    }

    func makeUIView(context: Context) -> TranscriptView
    {
        let collection = TranscriptView()
        collection.decide = { approval, allow in approve(approval, allow ? .allow : .deny) }
        feed.attach(collection)
        return collection
    }

    func updateUIView(_ view: TranscriptView, context: Context)
    {
    }

    static func dismantleUIView(_ view: TranscriptView, coordinator: TranscriptFeed)
    {
        coordinator.detach()
    }
}

final class TranscriptView: UICollectionView, UICollectionViewDelegate {
    private typealias Source = UICollectionViewDiffableDataSource<Int, String>
    private var source: Source!
    private var rows: [String: ChatRow] = [:]
    private var expanded = Set<String>()
    private var stick = true
    private var layingOut = false
    private var applying = false
    private var partial = false
    private var frames: [Speed] = []
    private var dragOffset: CGFloat = 0
    var categoryChanged: (() -> Void)?
    var decide: ((ApprovalRow, Bool) -> Void)?

    init()
    {
        let size = NSCollectionLayoutSize(widthDimension: .fractionalWidth(1), heightDimension: .estimated(60))
        let item = NSCollectionLayoutItem(layoutSize: size)
        let group = NSCollectionLayoutGroup.vertical(layoutSize: size, subitems: [item])
        let section = NSCollectionLayoutSection(group: group)
        section.contentInsets.bottom = 12
        super.init(frame: .zero, collectionViewLayout: UICollectionViewCompositionalLayout(section: section))
        backgroundColor = UIColor(Mono.background)
        contentInsetAdjustmentBehavior = .never
        allowsSelection = false
        alwaysBounceVertical = true
        keyboardDismissMode = .interactive
        delegate = self
        register(UICollectionViewCell.self, forCellWithReuseIdentifier: "row")
        source = Source(collectionView: self) { [weak self] collection, index, id in
            let cell = collection.dequeueReusableCell(withReuseIdentifier: "row", for: index)
            guard let self, let row = self.rows[id] else { return cell }
            let open = self.expanded.contains(id)
            cell.contentConfiguration = UIHostingConfiguration {
                TranscriptRow(row: row, expanded: open) { [weak self] value in
                    if value {
                        self?.expanded.insert(id)
                    } else {
                        self?.expanded.remove(id)
                    }
                } decide: { [weak self] approval, allow in
                    self?.decide?(approval, allow)
                }
                .id(id)
            }
            .margins(.all, 0)
            return cell
        }
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (view: TranscriptView, _) in
            view.categoryChanged?()
        }
        loading()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder)
    {
        fatalError()
    }

    func loading()
    {
        partial = false
        alpha = 1
        for speed in frames { speed.finish(drawn: false) }
        frames.removeAll()
        if !rows.isEmpty {
            rows = [:]
            source.apply(NSDiffableDataSourceSnapshot<Int, String>(), animatingDifferences: false)
        }
        let spinner = UIActivityIndicatorView(style: .medium)
        spinner.color = UIColor(Mono.accent)
        spinner.startAnimating()
        backgroundView = spinner
    }

    func display(_ update: RowUpdate, tap: Speed?, speed: Speed?)
    {
        let anchor = stick ? nil : readingPosition()
        applying = true
        UIView.performWithoutAnimation {
            partial = update.hasEarlier
            rows = update.rows
            if !update.sameIDs || !update.changed.isEmpty {
                var snapshot = source.snapshot()
                if !update.sameIDs {
                    snapshot.deleteAllItems()
                    snapshot.appendSections([0])
                    snapshot.appendItems(update.ids)
                }
                if !update.changed.isEmpty {
                    snapshot.reconfigureItems(update.changed)
                }
                source.apply(snapshot, animatingDifferences: false)
            }
            backgroundView = nil
            layoutIfNeeded()
            if let anchor, let index = source.indexPath(for: anchor.id) {
                for _ in 0..<3 {
                    guard let frame = layoutAttributesForItem(at: index)?.frame else { break }
                    let offset = frame.minY - anchor.y
                    if abs(contentOffset.y - offset) < 0.5 { break }
                    contentOffset.y = offset
                    layoutIfNeeded()
                }
            }
        }
        applying = false
        if let tap { frames.append(tap) }
        if let speed { frames.append(speed) }
        setNeedsLayout()
        layoutIfNeeded()
    }

    private func readingPosition() -> (id: String, y: CGFloat)?
    {
        guard let index = indexPathsForVisibleItems.min(), let id = source.itemIdentifier(for: index),
              let frame = layoutAttributesForItem(at: index)?.frame else { return nil }
        return (id, frame.minY - contentOffset.y)
    }

    private var end: CGFloat { max(0, contentSize.height - bounds.height) }

    override func layoutSubviews()
    {
        guard !layingOut else { return }
        layingOut = true
        defer { layingOut = false }
        super.layoutSubviews()
        guard !applying, bounds.height > 0, bounds.width > 0, backgroundView == nil else { return }
        // A tail with many hidden blocks can be shorter than the viewport.
        // Exposing it at the top would move it down when the prefix arrives.
        if partial && contentSize.height < bounds.height {
            alpha = 0
            return
        }
        if stick && !isDragging && !isDecelerating {
            // Self-sizing estimates change as the last cells come into view.
            // Settle them in this layout transaction, before the first frame.
            for _ in 0..<3 {
                let target = end
                if abs(contentOffset.y - target) < 0.5 { break }
                contentOffset.y = target
                super.layoutSubviews()
            }
        }
        if alpha == 0 { alpha = 1 }
        if window != nil {
            for speed in frames { speed.afterFrame() }
            frames.removeAll(keepingCapacity: true)
        }
    }

    override func didMoveToWindow()
    {
        super.didMoveToWindow()
        if window != nil { setNeedsLayout() }
    }

    func followEnd()
    {
        stopScrollingAndZooming()
        stick = true
        setNeedsLayout()
        layoutIfNeeded()
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView)
    {
        dragOffset = contentOffset.y
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView)
    {
        guard isDragging, !applying, !layingOut else { return }
        if contentOffset.y < dragOffset && end > 0 { stick = false }
        dragOffset = contentOffset.y
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool)
    {
        if !decelerate { atRest() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView)
    {
        atRest()
    }

    private func atRest()
    {
        stick = end - contentOffset.y <= 2
        if stick { setNeedsLayout() }
    }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool
    {
        stick = false
        return true
    }
}
