import MonoCore
import XCTest
@testable import MonoCode

nonisolated final class FullControlTests: XCTestCase {
    @MainActor private func demo() -> (FakePhoneModel, AppState)
    {
        let model = FakePhoneModel(initialScreen: ScreenProjects.shared, initialLink: LinkOnline.shared)
        return (model, AppState(model: model, launch: Speed("test")))
    }

    @MainActor private func wait(until done: () -> Bool) async throws
    {
        let deadline = ContinuousClock.now + .seconds(2)
        while !done() && ContinuousClock.now < deadline {
            await Task.yield()
        }
        XCTAssertTrue(done())
    }

    @MainActor func testPagesOverAProjectCloseOneByOne() async throws
    {
        let (model, state) = demo()
        let project = try XCTUnwrap(model.feed.value.projects.first)
        state.open(project)
        try await wait { state.path.count == 1 }
        state.appeared(depth: 1)
        let place = WorkPlace(project)
        state.open(.terminal(place))
        state.open(.terminal(place))
        XCTAssertEqual(state.path, [.project(project), .terminal(place)], "A second tap opens nothing more")
        state.appeared(depth: 2)
        state.back(from: 2)
        XCTAssertEqual(state.path, [.project(project)])
        XCTAssertTrue(model.screen.value is ScreenSessions, "The project stays open under it")
        state.appeared(depth: 1)
        state.back(from: 1)
        try await wait { state.path.isEmpty }
    }

    @MainActor func testPagesOverAChatGoWithIt() async throws
    {
        let (model, state) = demo()
        let chat = try XCTUnwrap(model.feed.value.earlier.first)
        state.open(chat)
        try await wait { state.path.count == 1 }
        state.appeared(depth: 1)
        let place = try XCTUnwrap(state.places.first)
        state.open(.folder(place, .changes))
        XCTAssertEqual(state.path.count, 2)
        _ = model.back()
        try await wait { state.path.isEmpty }
        XCTAssertTrue(state.extra.isEmpty)
    }

    @MainActor func testAProjectOpensOnceItsSheetIsGone() async throws
    {
        let (model, state) = demo()
        let project = try XCTUnwrap(model.feed.value.projects.first)
        state.addingProject = true
        state.added(project)
        XCTAssertFalse(state.addingProject)
        XCTAssertTrue(state.path.isEmpty)
        state.openAdded()
        try await wait { state.path == [.project(project)] }
        state.appeared(depth: 1)
        state.back(from: 1)
        try await wait { state.path.isEmpty }
        state.appeared(depth: 0)
        state.openAdded()
        XCTAssertTrue(model.screen.value is ScreenProjects, "Closing the sheet later opens nothing")
    }

    @MainActor func testWhatCountsAsALink()
    {
        for text in ["https://github.com/a/b", "git@github.com:a/b.git", "ssh://git@host/a/b", "owner/name"] {
            XCTAssertTrue(NewProjectLink.fits(text), text)
        }
        for text in ["", "monocode", "a/b/c", "/name", "owner/", "two words/name", "https://"] {
            XCTAssertFalse(NewProjectLink.fits(text), text)
        }
    }

    @MainActor func testWhatIsWrittenForACommitStaysWithItsFolder() async throws
    {
        let (model, _) = demo()
        let project = try XCTUnwrap(model.feed.value.projects.first)
        let field = UITextView()
        do {
            let changes = try XCTUnwrap(model.changes(machineId: project.machineId, projectId: project.project.id, cwd: nil))
            let message = CommitMessage()
            message.follow(changes)
            XCTAssertEqual(message.text, "")
            field.text = "Half a"
            message.textViewDidChange(field)
            changes.close()
        }
        let changes = try XCTUnwrap(model.changes(machineId: project.machineId, projectId: project.project.id, cwd: nil))
        let message = CommitMessage()
        message.field = field
        message.follow(changes)
        XCTAssertEqual(message.text, "Half a")
        changes.load()
        try await wait { changes.state.value.index != nil }
        changes.commit()
        try await wait { changes.state.value.commits == 1 }
        message.follow(changes)
        XCTAssertEqual(message.text, "")
        XCTAssertEqual(field.text, "")
        changes.close()
    }

    @MainActor func testAModelClosesWithItsPage() async throws
    {
        let (model, _) = demo()
        let project = try XCTUnwrap(model.feed.value.projects.first)
        weak var kept: Held<ChangesModel, ChangesState>?
        do {
            let page = Held(model.changes(machineId: project.machineId, projectId: project.project.id, cwd: nil))
            kept = page
            page.model?.load()
            try await wait { page.value?.index != nil }
        }
        try await wait { kept == nil }
    }
}
