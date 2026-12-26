import MonoCore
import SwiftUI

struct Transcript: UIViewRepresentable {
    let feed: TranscriptFeed
    let pick: (String, String, Bool) -> Void
    let approve: (ApprovalRow, Decision) -> Void

    func makeCoordinator() -> TranscriptFeed
    {
        feed
    }

    func makeUIView(context: Context) -> TranscriptView
    {
        let collection = TranscriptView(replies: feed.replies, picks: feed.picks)
        collection.pick = pick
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

enum TranscriptPosition: Equatable {
    case following
    case reading
    case fold(id: String, y: CGFloat, expanding: Bool)

    var stick: Bool { self == .following }

    mutating func atRest(distanceToEnd: CGFloat)
    {
        if distanceToEnd <= 2 { self = .following }
    }

    // A new line can arrive while a flick settles at the end. Following starts
    // on arrival, or the reply would grow out of view before the scroll rests.
    mutating func scrolled(from old: CGFloat, to new: CGFloat, end: CGFloat, dragging: Bool)
    {
        if case .fold = self { return }
        if new >= old && end - new <= 2 {
            self = .following
        } else if dragging && end > 0 && new < min(old, end) {
            self = .reading
        }
    }

    mutating func scrollToTop(end: CGFloat)
    {
        if end > 0 { self = .reading }
    }

    func foldOffset(top: CGFloat, end: CGFloat) -> CGFloat?
    {
        guard case let .fold(_, y, _) = self else { return nil }
        return min(end, max(0, top - y))
    }

    mutating func finishFold(distanceToEnd: CGFloat)
    {
        guard case .fold = self else { return }
        self = .reading
        atRest(distanceToEnd: distanceToEnd)
    }
}

final class TranscriptView: UICollectionView, UICollectionViewDelegate {
    private typealias Source = UICollectionViewDiffableDataSource<Int, String>
    private let transcriptLayout = TranscriptLayout()
    private var source: Source!
    private var rows: [String: ChatRow] = [:]
    private var expanded = Set<String>()
    private var position = TranscriptPosition.following
    private var layingOut = false
    private var applying = false
    private var partial = false
    private var frames: [Speed] = []
    private var dragOffset: CGFloat = 0
    var categoryChanged: (() -> Void)?
    var decide: ((ApprovalRow, Bool) -> Void)?
    var pick: ((String, String, Bool) -> Void)?
    private let replies: ReplyStatus
    private let picks: PickStatus
    private let answers = AnswerGuard()
    private var asked: [String] = []

    init(replies: ReplyStatus, picks: PickStatus = PickStatus())
    {
        self.replies = replies
        self.picks = picks
        super.init(frame: .zero, collectionViewLayout: transcriptLayout)
        // display() restores its own reading anchor. layoutSubviews() owns
        // following and fold offsets, including intermediate animation frames.
        transcriptLayout.isReading = { [weak self] in
            self?.position == .reading && self?.applying == false
        }
        backgroundColor = UIColor(Mono.background)
        contentInsetAdjustmentBehavior = .never
        selfSizingInvalidation = .enabled
        allowsSelection = false
        alwaysBounceVertical = true
        keyboardDismissMode = .interactive
        delegate = self
        register(TranscriptCell.self, forCellWithReuseIdentifier: "row")
        source = Source(collectionView: self) { [weak self] collection, index, id in
            let cell = collection.dequeueReusableCell(withReuseIdentifier: "row", for: index)
            self?.configure(cell, id: id)
            return cell
        }
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (view: TranscriptView, _) in
            view.transcriptLayout.forgetMeasurements()
            for cell in view.visibleCells { cell.invalidateIntrinsicContentSize() }
            view.categoryChanged?()
        }
        loading()
    }

    private func configure(_ cell: UICollectionViewCell, id: String)
    {
        guard let row = rows[id] else { return }
        let open = expanded.contains(id)
        cell.contentConfiguration = UIHostingConfiguration { [replies, picks] in
            TranscriptRow(row: row, expanded: open) { [weak self] value in
                self?.beginFold(id: id, expanding: value) ?? {}
            } decide: { [weak self] approval, allow in
                guard let self, answers.settled else { return }
                decide?(approval, allow)
            } pick: { [weak self] key, text, ticked in
                self?.pick?(key, text, ticked)
            }
            .id(id)
            .environmentObject(replies)
            .environmentObject(picks)
        }
        .margins(.all, 0)
    }

    private func beginFold(id: String, expanding: Bool) -> () -> Void
    {
        if expanding {
            expanded.insert(id)
        } else {
            expanded.remove(id)
        }
        guard let index = source.indexPath(for: id), let frame = layoutAttributesForItem(at: index)?.frame else {
            return {}
        }
        let anchor = TranscriptPosition.fold(id: id, y: frame.minY - contentOffset.y, expanding: expanding)
        position = anchor
        return { [weak self] in
            guard let self, position == anchor else { return }
            setNeedsLayout()
            layoutIfNeeded()
            position.finishFold(distanceToEnd: end - contentOffset.y)
            if position.stick { setNeedsLayout() }
        }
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
            asked = []
            transcriptLayout.setIDs([])
            source.applySnapshotUsingReloadData(NSDiffableDataSourceSnapshot<Int, String>())
        }
        let spinner = UIActivityIndicatorView(style: .medium)
        spinner.color = UIColor(Mono.accent)
        spinner.startAnimating()
        backgroundView = spinner
    }

    func display(_ update: RowUpdate, tap: Speed?, speed: Speed?)
    {
        #if DEBUG || SPEED_LOG
        let began = CACurrentMediaTime()
        defer { Speed.elapsed("display", since: began) }
        #endif
        let anchor = position == .reading ? readingPosition() : nil
        applying = true
        UIView.performWithoutAnimation {
            let reload = rows.isEmpty || (partial && position.stick && !isDragging && !isDecelerating)
            partial = update.hasEarlier
            if update.sameIDs {
                for id in update.changed {
                    rows[id] = update.rows[id]
                }
                // A diffable data source forbids reconfigureItems(at:), and a snapshot costs a diff of every row.
                // Rows off screen pick up their new content when they are next dequeued.
                for id in update.changed {
                    if let index = source.indexPath(for: id), let cell = cellForItem(at: index) {
                        configure(cell, id: id)
                        cell.invalidateIntrinsicContentSize()
                    }
                }
            } else {
                var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
                snapshot.appendSections([0])
                snapshot.appendItems(update.ids)
                rows = update.rows
                if !reload && !update.changed.isEmpty {
                    snapshot.reconfigureItems(update.changed)
                }
                transcriptLayout.setIDs(update.ids)
                if reload {
                    source.applySnapshotUsingReloadData(snapshot)
                } else {
                    source.apply(snapshot, animatingDifferences: false)
                }
            }
            // What waits for an answer is at the end.
            let asked = update.ids.suffix(20).filter { rows[$0]?.asks == true }
            if asked != self.asked {
                self.asked = asked
                answers.moved()
            }
            if backgroundView != nil { backgroundView = nil }
            if let anchor, let index = source.indexPath(for: anchor.id) {
                layoutIfNeeded()
                for _ in 0..<3 {
                    guard let frame = layoutAttributesForItem(at: index)?.frame else { break }
                    let offset = frame.minY - anchor.y
                    if abs(contentOffset.y - offset) < 0.5 { break }
                    contentOffset.y = offset
                    layoutIfNeeded()
                }
            }
            applying = false
            if let tap { frames.append(tap) }
            if let speed { frames.append(speed) }
            #if DEBUG || SPEED_LOG
            let layoutStart = CACurrentMediaTime()
            #endif
            setNeedsLayout()
            layoutIfNeeded()
            #if DEBUG || SPEED_LOG
            Speed.elapsed("layout", since: layoutStart)
            #endif
        }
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
        if !isDragging && !isDecelerating {
            // Self-sizing estimates change as the last cells come into view.
            // Settle them in this layout transaction, before the first frame.
            for _ in 0..<3 {
                let target: CGFloat
                if case let .fold(id, _, _) = position {
                    guard let index = source.indexPath(for: id), let frame = layoutAttributesForItem(at: index)?.frame,
                          let offset = position.foldOffset(top: frame.minY, end: end) else {
                        position = .reading
                        break
                    }
                    target = offset
                } else if position.stick {
                    target = end
                } else {
                    break
                }
                if abs(contentOffset.y - target) < 0.5 { break }
                contentOffset.y = target
                super.layoutSubviews()
            }
        }
        // A tail with hidden blocks can shrink below the viewport as the
        // last cells settle. Showing it now would jump when the prefix arrives.
        if partial && contentSize.height < bounds.height {
            alpha = 0
            return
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
        #if DEBUG || SPEED_LOG
        if window != nil { SpeedProbe.start(self) }
        #endif
    }

    #if DEBUG || SPEED_LOG
    func probeScroll(by distance: CGFloat)
    {
        position = .reading
        contentOffset.y = max(0, contentOffset.y + distance)
    }
    #endif

    func followEnd()
    {
        stopScrollingAndZooming()
        position = .following
        setNeedsLayout()
        layoutIfNeeded()
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView)
    {
        if case .fold = position { position = .reading }
        dragOffset = contentOffset.y
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView)
    {
        guard isDragging || isDecelerating, !applying, !layingOut else { return }
        position.scrolled(from: dragOffset, to: contentOffset.y, end: end, dragging: isDragging)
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
        position.atRest(distanceToEnd: end - contentOffset.y)
        if position.stick { setNeedsLayout() }
    }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool
    {
        position.scrollToTop(end: end)
        return true
    }

    func scrollViewDidScrollToTop(_ scrollView: UIScrollView)
    {
        atRest()
    }
}
