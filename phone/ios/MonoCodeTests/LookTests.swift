import MonoCore
import SwiftUI
import XCTest
@testable import MonoCode

nonisolated final class LookTests: XCTestCase {
    func testMascotMatchesTypeScriptSeeds() throws
    {
        let samples: [(cwd: String, name: String, color: Int)] = [
            ("/home/dev/monocode", "invader", 1),
            ("/home/dev/日本語", "cat", 8),
            ("/var/www/my-app", "skull", 1),
            ("/tmp/foo", "skull", 7),
            ("/a/b/c", "frog", 4),
            ("/projects/iphone-app", "frog", 2),
            ("/home/dev/Documents", "mushroom", 1),
        ]
        for sample in samples {
            let seed = ProjectMascot.seed(from: sample.cwd)
            XCTAssertEqual(ProjectMascot.mascotName(project: seed), sample.name, sample.cwd)
            XCTAssertEqual(ProjectMascot.colorIndex(project: seed), sample.color, sample.cwd)
        }
    }

    func testSessionDisplayTitle() throws
    {
        XCTAssertEqual(ModelDisplayKt.sessionDisplayTitle(title: "claude · **Fix** it", harness: "claude"), "Fix it")
        XCTAssertEqual(ModelDisplayKt.sessionDisplayTitle(title: "", harness: "claude"), "Untitled session")
    }

    @MainActor func testProjectIsReachableOnlyThroughAnOnlineHub() throws
    {
        let model = FakePhoneModel(initialScreen: ScreenProjects.shared, initialLink: LinkOnline.shared)
        let projects = try XCTUnwrap(model.projects.value)
        let up = try XCTUnwrap(projects.first { $0.machine?.online != false })
        let down = try XCTUnwrap(projects.first { $0.machine?.online == false })
        XCTAssertTrue(up.isReachable(over: LinkOnline.shared))
        XCTAssertFalse(up.isReachable(over: LinkOffline(message: "timeout")))
        XCTAssertFalse(up.isReachable(over: LinkConnecting.shared))
        XCTAssertFalse(down.isReachable(over: LinkOnline.shared))
    }

    @MainActor func testSymbolPictureIsDrawnOnceAndFollowsTextSize() throws
    {
        func key(_ size: DynamicTypeSize) -> SymbolPicture.Key
        {
            SymbolPicture.Key(name: "terminal", style: .footnote, weight: .regular, size: size, bold: false)
        }
        let normal = SymbolPictures.image(key(.large))
        XCTAssertGreaterThan(normal.size.width, 0)
        XCTAssertTrue(normal === SymbolPictures.image(key(.large)))
        XCTAssertGreaterThan(SymbolPictures.image(key(.accessibility3)).size.width, normal.size.width)
        for weight in [UIImage.SymbolWeight.regular, .semibold] {
            let drawn = [false, true].map { bold in
                SymbolPictures.image(SymbolPicture.Key(name: "chevron.right", style: .caption1, weight: weight,
                                                       size: .large, bold: bold)).pngData()
            }
            XCTAssertNotEqual(drawn[0], drawn[1], "Bold Text makes the symbol heavier")
        }
    }

    @MainActor func testModelNameFromCatalog() throws
    {
        let model = FakePhoneModel(initialScreen: ScreenProjects.shared, initialLink: LinkOnline.shared)
        let name = model.modelDisplayName(projectId: "proj-monocode", harness: "claude", modelId: "claude:opus-5.5")
        XCTAssertEqual(name, "Opus 5.5")
        let fallback = model.modelDisplayName(projectId: "proj-monocode", harness: "claude", modelId: "claude:unknown-9")
        XCTAssertFalse(fallback.isEmpty)
    }

    @MainActor func testEffortLevel() throws
    {
        XCTAssertEqual(EffortLevel.bars(for: "high"), 3)
        XCTAssertNil(EffortLevel.bars(for: "turbo"))
        XCTAssertEqual(EffortLevel.name(for: "high"), "High")
        XCTAssertEqual(EffortLevel.name(for: "xhigh"), "Extra high")
    }

    func testUnavailableAgentsLine() throws
    {
        XCTAssertEqual(NewSessionSheet.unavailable(1), "1 agent unavailable")
        XCTAssertEqual(NewSessionSheet.unavailable(2), "2 agents unavailable")
    }
}
