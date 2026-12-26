import MonoCore
import SwiftUI
import XCTest
@testable import MonoCode

nonisolated final class LookTests: XCTestCase {
    @MainActor func testProjectPictureUsesTheSpriteUntilItsIconIsReady() throws
    {
        let hash = String(repeating: "d", count: 64)
        let look = ProjectLook(color: "#1234ab", sprite: "8000000000000001", icon: hash)
        let picture = ProjectMascot(cwd: "/monocode", look: look)
        XCTAssertEqual(picture.choice(in: [:]), .sprite(bits: 0x8000000000000001, rgb: 0x1234ab))
        let image = UIImage()
        XCTAssertEqual(picture.choice(in: [hash: image]), .icon(image))
        XCTAssertEqual(ProjectMascot(cwd: "/monocode", look: nil).choice(in: [:]),
                       .sprite(bits: 0x247edbff7e5aa500, rgb: 0x459bf7))
        let colorOnly = ProjectLook(color: "#1234ab", sprite: nil, icon: nil)
        XCTAssertEqual(ProjectMascot(cwd: "/monocode", look: colorOnly).choice(in: [:]),
                       .sprite(bits: 0x247edbff7e5aa500, rgb: 0x1234ab))
    }

    @MainActor func testTheDemoIconIsDecodedOnlyOnce() async throws
    {
        let model = FakePhoneModel(initialScreen: ScreenChats.shared, initialLink: LinkOnline.shared)
        let hash = try XCTUnwrap(model.feed.value.projects.compactMap { $0.project.look?.icon }.first)
        let icons = ProjectImages()
        await icons.update(model.icons.value)
        let image = try XCTUnwrap(icons.images[hash])
        await icons.update(model.icons.value)
        XCTAssertTrue(image === icons.images[hash])
        await icons.update([:])
        XCTAssertTrue(icons.images.isEmpty)
    }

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

    @MainActor func testChatAge() throws
    {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func age(_ minutes: Int64) -> String?
        {
            ChatAge.text(Int64(now.timeIntervalSince1970 * 1_000) - minutes * 60_000, now: now)
        }
        XCTAssertNil(ChatAge.text(0, now: now))
        XCTAssertEqual(age(-3), "now", "A machine's clock can be ahead of the phone's")
        XCTAssertEqual(age(0), "now")
        XCTAssertEqual(age(59), "59m")
        XCTAssertEqual(age(60), "1h")
        XCTAssertEqual(age(1_439), "23h")
        let day = now.addingTimeInterval(-3 * 86_400)
        XCTAssertEqual(age(3 * 1_440), day.formatted(.dateTime.weekday(.abbreviated)))
        let week = now.addingTimeInterval(-7 * 86_400)
        XCTAssertEqual(age(7 * 1_440), week.formatted(.dateTime.day().month(.abbreviated)))
    }

    @MainActor func testAChatThatRanOnAMachineThatIsOffSaysSo() throws
    {
        let ran = try XCTUnwrap(FakePhoneModel(initialScreen: ScreenChats.shared, initialLink: LinkOnline.shared).feed.value.working.first)
        func line(offline: Bool) -> String
        {
            let chat = FeedChat(machineId: ran.machineId, machine: "Mac", project: ran.project, row: ran.row,
                                finished: false, offline: offline, answering: false)
            XCTAssertEqual(chat.working, !offline)
            return FeedChatRow(chat: chat, now: .now, showsProject: true, open: {}).line
        }
        XCTAssertEqual(line(offline: false), ran.row.line)
        XCTAssertEqual(line(offline: true), "Mac can't be reached")
    }

    @MainActor func testMachineNotes() throws
    {
        func machine(_ name: String, _ link: any MonoCore.Link, outdated: Bool = false) -> FeedMachine
        {
            FeedMachine(id: name, name: name, link: link, outdated: outdated, loaded: true, full: false)
        }
        let off = LinkOffline(message: "timeout")
        XCTAssertEqual(MachineNote.notes(for: []), [])
        XCTAssertEqual(MachineNote.notes(for: [machine("Mac", LinkOnline.shared), machine("Pi", off)]), [])
        XCTAssertEqual(MachineNote.notes(for: [machine("Mac", off)]).count, 1)
        XCTAssertEqual(MachineNote.notes(for: [machine("Mac", off), machine("Pi", off)]).count, 1)
        XCTAssertEqual(MachineNote.notes(for: [machine("Mac", LinkOnline.shared, outdated: true),
                                               machine("Pi", LinkUnauthorized.shared)]).count, 2)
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
        XCTAssertEqual(EffortLevel.name(for: "high"), "High")
        XCTAssertEqual(EffortLevel.name(for: "xhigh"), "Extra high")
    }
}
