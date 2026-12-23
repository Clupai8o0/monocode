import MonoCore
import SwiftUI

enum RecallText {
    static func count(total: Int, fresh: Int) -> String
    {
        let due = "\(total - fresh) due"
        return fresh == 0 ? due : "\(due) · \(fresh) new"
    }

    static func offline(_ pending: Int32) -> String
    {
        let noun = pending == 1 ? "answer" : "answers"
        return "Offline. \(pending) \(noun) will sync later."
    }

    static func schedule(_ due: Int64?) -> String
    {
        guard let due else { return "No more reviews scheduled" }
        let date = Date(timeIntervalSince1970: Double(due) / 1_000)
        return "Next card due " + DateFormatter.localizedString(from: date, dateStyle: .medium, timeStyle: .short)
    }

    static func kind(_ kind: String) -> String
    {
        switch kind {
        case "pattern": "Which pattern?"
        case "plan": "Plan it"
        case "trace": "Trace it"
        case "cost": "How fast?"
        case "watch": "Watch it"
        default: kind
        }
    }
}

struct RecallScreen: View {
    @EnvironmentObject private var app: AppState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let state = app.recall
        let item = state.queue?.items.first
        VStack(spacing: 0) {
            if state.offline {
                Text(verbatim: RecallText.offline(state.pending))
                    .font(.caption)
                    .foregroundStyle(Mono.needsYou)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 8)
                    .background(Mono.needsYou.opacity(0.08))
                    .accessibilityIdentifier("recall-offline")
            }
            ZStack {
                if let item {
                    RecallCard(item: item)
                        .id(item)
                        .transition(.opacity)
                } else {
                    RecallEmpty(queue: state.queue, refreshing: state.refreshing)
                        .transition(.opacity)
                }
            }
            .animation(reduceMotion ? nil : .linear(duration: 0.15), value: item)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("recall-content")
        }
        .background(Mono.background)
        .backBar(title: "Recall")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                HStack(spacing: 8) {
                    Button(action: app.openCourses) {
                        Text("Courses")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(Mono.accent)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("recall-courses")
                    .layoutPriority(1)
                    if let items = state.queue?.items, !size.isAccessibilitySize {
                        let fresh = items.count(where: { $0.isNew })
                        ViewThatFits(in: .horizontal) {
                            Text(verbatim: RecallText.count(total: items.count, fresh: fresh))
                                .font(.caption)
                                .foregroundStyle(Mono.textMuted)
                                .fixedSize()
                                .accessibilityIdentifier("recall-count")
                            Color.clear.frame(width: 0, height: 0)
                        }
                    }
                }
                .lineLimit(1)
            }
            .plainBarItem()
        }
        .refreshable { [app] in await app.refreshRecall() }
    }
}

extension AppState {
    func refreshRecall() async
    {
        model.refresh()
        let deadline = ContinuousClock.now + .seconds(5)
        // The serial Recall worker publishes refreshing after refresh() returns.
        repeat {
            try? await Task.sleep(for: .milliseconds(100))
        } while model.recall.value.refreshing && !Task.isCancelled && ContinuousClock.now < deadline
    }
}

struct RecallEmpty: View {
    let queue: ReviewQueue?
    let refreshing: Bool

    var body: some View {
        GeometryReader { space in
            ScrollView {
                VStack(spacing: 8) {
                    if let queue {
                        Text("All done for today").font(.title2.weight(.semibold))
                        Text(verbatim: RecallText.schedule(queue.nextDue?.int64Value)).foregroundStyle(Mono.textMuted)
                    } else if !refreshing {
                        Text("No courses on this phone yet").font(.title2.weight(.semibold))
                        Text("Sync a course from your laptop, then pull to refresh.").foregroundStyle(Mono.textMuted)
                    } else {
                        ProgressView()
                    }
                }
                .font(.subheadline)
                .lineSpacing(2)
                .multilineTextAlignment(.center)
                .padding(24)
                .frame(maxWidth: .infinity, minHeight: space.size.height)
            }
            .scrollBounceBehavior(.always)
        }
    }
}
