#if DEBUG || SPEED_LOG
import UIKit

// Opens the 2,000-block demo chat four times by itself, follows the streaming reply, then scrolls up through it.
// Start with: demo true bigchat true probe true
final class SpeedProbe {
    static let wanted = ProcessInfo.processInfo.arguments.contains("probe")
    private static var current: SpeedProbe?
    private static var ready = false

    private weak var view: TranscriptView?
    private var link: CADisplayLink?
    private var observer: CFRunLoopObserver?
    private var woke: CFTimeInterval = 0
    private var last: CFTimeInterval = 0
    private var began: CFTimeInterval = 0
    private var scrolling = false
    private var frames = 0
    private var late = 0
    private var busy: [Double] = []

    static func open(_ state: AppState)
    {
        guard wanted else { return }
        Task {
            try? await Task.sleep(for: .seconds(1.5))
            guard let project = state.board.feed.projects.first(where: { $0.project.name == "monocode" }) else { return }
            state.select(.projects)
            try? await Task.sleep(for: .seconds(1))
            state.open(project)
            try? await Task.sleep(for: .seconds(1))
            guard let chat = state.sessions?.first else { return }
            // The first chat after a launch also pays for loading SwiftUI's navigation.
            for _ in 0..<3 {
                state.open(chat)
                try? await Task.sleep(for: .seconds(1.5))
                state.back(from: 2)
                try? await Task.sleep(for: .seconds(1.5))
            }
            ready = true
            state.open(chat)
        }
    }

    static func start(_ view: TranscriptView)
    {
        guard wanted, ready, current == nil else { return }
        current = SpeedProbe(view)
    }

    private init(_ view: TranscriptView)
    {
        self.view = view
        let activities = CFRunLoopActivity.afterWaiting.rawValue | CFRunLoopActivity.beforeWaiting.rawValue
        // Last in line, so Core Animation's own commit counts as part of the frame.
        observer = CFRunLoopObserverCreateWithHandler(nil, activities, true, CFIndex.max) { [weak self] _, activity in
            MainActor.assumeIsolated { self?.turn(activity) }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    private func turn(_ activity: CFRunLoopActivity)
    {
        let now = CACurrentMediaTime()
        if activity == .afterWaiting {
            woke = now
        } else if woke > 0 {
            busy.append((now - woke) * 1_000)
            woke = 0
        }
    }

    @objc private func tick(_ link: CADisplayLink)
    {
        if began == 0 { began = link.timestamp }
        if last > 0 {
            frames += 1
            if link.timestamp - last > link.duration * 1.5 { late += 1 }
        }
        last = link.timestamp
        let time = link.timestamp - began
        if time < 2 {
            // Opening the chat is timed by `speed chat`.
            clear()
        } else if time > 22 && !scrolling {
            report("follow")
            scrolling = true
        } else if time > 30 {
            report("scroll")
            link.invalidate()
            CFRunLoopRemoveObserver(CFRunLoopGetMain(), observer, .commonModes)
        } else if scrolling {
            view?.probeScroll(by: -40)
        }
    }

    private func clear()
    {
        frames = 0
        late = 0
        busy.removeAll()
    }

    private func report(_ phase: String)
    {
        busy.sort()
        guard let worst = busy.last else { return }
        Speed.note("probe \(phase): frames \(frames) late \(late)"
            + String(format: " busy median %.2f p99 %.2f max %.2f", busy[busy.count / 2], busy[busy.count * 99 / 100], worst)
            + " over8ms \(busy.count(where: { $0 > 8 }))")
        clear()
    }
}
#endif
