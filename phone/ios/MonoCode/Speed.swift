import os
import UIKit

final class Speed {
    private static let poster = OSSignposter(subsystem: "com.clupai.monocode.next", category: "speed")
    nonisolated private static let log = Logger(subsystem: "com.clupai.monocode.next", category: "speed")
    #if DEBUG || SPEED_LOG
    nonisolated static func elapsed(_ name: StaticString, since start: CFTimeInterval)
    {
        let ms = (CACurrentMediaTime() - start) * 1_000
        log.notice("speed \(name.description, privacy: .public) \(ms, format: .fixed(precision: 2), privacy: .public)")
    }
    #endif
    private let start = CACurrentMediaTime()
    private let name: StaticString
    private var interval: OSSignpostIntervalState?
    private var scheduled = false

    init(_ name: StaticString)
    {
        self.name = name
        interval = Self.poster.beginInterval(name, id: Self.poster.makeSignpostID())
    }

    func afterFrame()
    {
        guard !scheduled, interval != nil else { return }
        scheduled = true
        let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
        link.add(to: .main, forMode: .common)
    }

    @objc private func frame(_ link: CADisplayLink)
    {
        link.invalidate()
        finish()
    }

    func finish(drawn: Bool = true)
    {
        guard let interval else { return }
        self.interval = nil
        if drawn {
            Self.poster.endInterval(name, interval)
        } else {
            Self.poster.endInterval(name, interval, "dropped")
        }
        #if DEBUG || SPEED_LOG
        if drawn {
            let elapsed = (CACurrentMediaTime() - start) * 1_000
            Self.log.notice("speed \(self.name.description, privacy: .public) \(elapsed, format: .fixed(precision: 2), privacy: .public)")
        }
        #endif
    }
}
