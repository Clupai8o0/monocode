import MonoCore
import SwiftUI

struct Courses: View {
    @EnvironmentObject private var app: AppState
    @LocalState private var expanded = Set<String>()

    var body: some View {
        let courses = app.recall.courses
        Group {
            if courses.isEmpty {
                RecallEmpty(queue: nil, refreshing: app.recall.refreshing)
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(courses, id: \.slug) { course in
                            courseButton(course)
                            if expanded.contains(course.slug) {
                                RecallLinks(links: course.links)
                                ForEach(course.units, id: \.id) { unit in
                                    Text(verbatim: unit.title)
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(Mono.textMuted)
                                        .padding(.top, 20)
                                        .padding(.bottom, 4)
                                    ForEach(unit.steps, id: \.id) { step in
                                        stepRow(course.slug, step)
                                    }
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 20)
                    .padding(.vertical, 12)
                }
                .scrollBounceBehavior(.always)
            }
        }
        .background(Mono.background)
        .backBar(title: "Courses", depth: 2)
        .onChange(of: courses.map(\.slug), initial: true) { _, slugs in
            expanded = slugs.count == 1 ? Set(slugs) : []
        }
        .refreshable { [app] in await app.refreshRecall() }
    }

    private func courseButton(_ course: CourseOutline) -> some View
    {
        let open = expanded.contains(course.slug)
        let progress = "\(course.done) of \(course.total) steps done"
        return Button {
            if open {
                expanded.remove(course.slug)
            } else {
                expanded.insert(course.slug)
            }
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: course.title).font(.title2.weight(.semibold)).foregroundStyle(Mono.text)
                Text(verbatim: progress).font(.caption).foregroundStyle(Mono.textMuted)
            }
        }
        .buttonStyle(ListRowStyle(minimumHeight: 44))
        .padding(.horizontal, -16)
        .accessibilityLabel(Text(verbatim: course.title))
        .accessibilityValue(Text(verbatim: progress))
        .accessibilityHint(open ? "Close" : "Open")
        .accessibilityIdentifier("recall-course-\(course.slug)")
    }

    @ViewBuilder private func stepRow(_ slug: String, _ step: StepOutline) -> some View
    {
        let color = step.done ? Mono.textMuted : step.current ? Mono.accent : Mono.text
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            Text(step.done ? "✓" : step.current ? "→" : "○")
                .frame(minWidth: 24, alignment: .leading)
                .accessibilityHidden(true)
            Text(verbatim: step.title)
        }
        .foregroundStyle(color)
        .padding(.vertical, 8)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: step.title))
        .accessibilityValue(step.done ? "Done" : step.current ? "Current step" : "Not started")
        .accessibilityIdentifier("recall-step-\(slug)-\(step.id)")
        RecallLinks(links: step.links)
            .padding(.leading, 24)
    }
}

struct RecallLinks: View {
    @EnvironmentObject private var app: AppState
    let links: [DeckLink]

    var body: some View {
        ForEach(links.indices, id: \.self) { index in
            let link = links[index]
            Button {
                open(link)
            } label: {
                HStack(spacing: 6) {
                    Text(verbatim: link.title).lineLimit(1)
                    Text("↗").accessibilityHidden(true)
                }
                .font(.subheadline)
                .foregroundStyle(Mono.accent)
            }
            .buttonStyle(ListRowStyle(minimumHeight: 44))
            .padding(.horizontal, -16)
            .accessibilityLabel(Text(verbatim: link.title))
            .accessibilityHint("Opens in browser")
            .accessibilityIdentifier("recall-link")
        }
    }

    private func open(_ link: DeckLink)
    {
        let failure = "No app can open this link."
        guard let url = URL(string: link.url) else {
            app.model.showNotice(message: failure)
            return
        }
        UIApplication.shared.open(url) { opened in
            if !opened {
                app.model.showNotice(message: failure)
            }
        }
    }
}
