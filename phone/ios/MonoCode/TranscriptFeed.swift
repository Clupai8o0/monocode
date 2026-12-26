import MonoCore
import UIKit

struct Latest<Value> {
    private var pending: Value?
    var hasValue: Bool { pending != nil }

    @discardableResult
    mutating func offer(_ value: Value) -> Value?
    {
        defer { pending = value }
        return pending
    }

    mutating func take() -> Value?
    {
        defer { pending = nil }
        return pending
    }
}

final class TranscriptFeed {
    let replies = ReplyStatus()
    let picks = PickStatus()
    private struct Request {
        let input: SessionInput
        let speed: Speed?
    }

    private weak var view: TranscriptView?
    private var builder = RowBuilder()
    private var worker: Task<Void, Never>?
    private var latest: SessionInput?
    private var queue = Latest<Request>()
    private var first = true
    private var nextDraw = ContinuousClock.now
    private let tap: Speed?

    init(tap: Speed?)
    {
        self.tap = tap
    }

    func attach(_ view: TranscriptView)
    {
        self.view = view
        view.categoryChanged = { [weak self] in self?.rebuild() }
        rebuild()
    }

    func detach()
    {
        reset()
        view = nil
    }

    func followEnd()
    {
        view?.followEnd()
    }

    func receive(_ session: HostSession?)
    {
        guard let session else {
            reset()
            view?.loading()
            return
        }
        let speed = Speed("session")
        latest = SessionInput(session: session)
        rebuild(speed)
    }

    private func reset()
    {
        worker?.cancel()
        worker = nil
        queue.take()?.speed?.finish(drawn: false)
        latest = nil
        first = true
        builder = RowBuilder()
        nextDraw = .now
    }

    private func rebuild(_ speed: Speed? = nil)
    {
        guard let latest else { return }
        if speed != nil || !queue.hasValue {
            let replaced = queue.offer(Request(input: latest, speed: speed))
            replaced?.speed?.finish(drawn: false)
        }
        guard worker == nil, view != nil else { return }
        worker = Task { await drain() }
    }

    private func drain() async
    {
        while let view, queue.hasValue {
            // Wait before taking a value so a burst during the delay coalesces too.
            if nextDraw > .now {
                try? await Task.sleep(until: nextDraw, clock: .continuous)
            }
            guard !Task.isCancelled, let request = queue.take() else { return }
            let fonts = RowFonts(category: view.traitCollection.preferredContentSizeCategory)
            let update = await builder.build(request.input, fonts: fonts, tailOnly: first)
            guard !Task.isCancelled else {
                request.speed?.finish(drawn: false)
                return
            }
            view.display(update, tap: first ? tap : nil, speed: request.speed)
            first = false
            nextDraw = .now + .milliseconds(50)
            if update.hasEarlier && !queue.hasValue {
                queue.offer(Request(input: request.input, speed: nil))
            }
        }
        worker = nil
    }
}
