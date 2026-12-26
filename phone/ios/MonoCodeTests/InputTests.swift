import MonoCore
import SwiftUI
import XCTest
import UIKit
@testable import MonoCode

nonisolated final class InputTests: XCTestCase {
    @MainActor func testTerminalRepliesUseSevenBitControlsAndKeepUTF8()
    {
        XCTAssertEqual(shellInput([0x9B, 0x36, 0x6E]), "\u{1B}[6n")
        let word = "ě😀"
        let bytes = [0, 0x9D] + Array(word.utf8) + [0x9C]
        XCTAssertEqual(shellInput(bytes.dropFirst()), "\u{1B}]\(word)\u{1B}\\")
        XCTAssertEqual(shellInput(Array(word.utf8)[...]), word)
    }

    @MainActor func testOtherFieldKeepsLiteralAnswerAcrossRecreation()
    {
        var answer = ""
        let other = OtherField(text: Binding(get: { answer }, set: { answer = $0 }))
        let field = other.makeField()
        XCTAssertEqual(field.accessibilityLabel, "Other")
        XCTAssertEqual(field.smartDashesType, .no)
        XCTAssertEqual(field.smartQuotesType, .no)
        XCTAssertEqual(field.smartInsertDeleteType, .no)
        XCTAssertEqual(field.autocapitalizationType, .none)
        field.text = "--force \"hello\""
        field.sendActions(for: .editingChanged)
        XCTAssertEqual(answer, "--force \"hello\"")
        XCTAssertEqual(other.makeField().text, answer)
    }

    @MainActor func testLiteralCommandAndKeyboardTraits()
    {
        let field = UITextView()
        ComposerText.configure(field)
        XCTAssertEqual(field.smartDashesType, .no)
        XCTAssertEqual(field.smartQuotesType, .no)
        XCTAssertEqual(field.autocorrectionType, .default)
        XCTAssertEqual(field.returnKeyType, .default)
        field.insertText("--flag \"x\"")
        XCTAssertEqual(ComposerText.message(field.text), "--flag \"x\"")
        ComposerText.set("", in: field)
        XCTAssertEqual(field.text, "")
        ComposerText.set("keep me", in: field)
        XCTAssertEqual(field.accessibilityValue, "keep me")
        XCTAssertEqual(ComposerText.message("  first\nsecond \n"), "first\nsecond")
    }

    @MainActor func testTokenEditsKeepOnlyBulletsInHiddenField()
    {
        var value = ""
        let text = Binding(get: { value }, set: { value = $0 })
        let hidden = TokenField(text: text, secure: true, focused: true, editing: { _ in }, next: {})
        let coordinator = hidden.makeCoordinator()
        let field = UITextField()
        let insert = NSRange(location: 0, length: 0)
        XCTAssertFalse(coordinator.textField(field, shouldChangeCharactersIn: insert, replacementString: "a_b"))
        XCTAssertEqual(field.text, "•••")
        let edit = NSRange(location: 1, length: 1)
        XCTAssertFalse(coordinator.textField(field, shouldChangeCharactersIn: edit, replacementString: "-"))
        XCTAssertEqual(value, "a-b")
        XCTAssertEqual(field.text, "•••")
    }

    @MainActor func testRefusalNeverReplacesNewTyping()
    {
        XCTAssertEqual(ComposerText.restoring("old", before: " \n"), "old")
        XCTAssertEqual(ComposerText.restoring("old", before: " new "), "old\n\n new ")
    }

    @MainActor func testPickUsesTheLiveFieldAndDoesNotSendOrFocus() throws
    {
        let model = FakePhoneModel(initialScreen: ScreenChats.shared, initialLink: LinkOnline.shared)
        model.openChat(chat: try XCTUnwrap(model.feed.value.earlier.first))
        let chat = try XCTUnwrap(model.screen.value as? ScreenChat)
        let state = ComposerState(model: model, chat: chat, feed: TranscriptFeed(tap: nil))
        let field = UITextView()
        state.field = field
        field.text = "Typed"
        state.textViewDidChange(field)
        field.text = "Typed more"
        field.setMarkedText("かな", selectedRange: NSRange(location: 2, length: 0))
        let live = try XCTUnwrap(field.text)
        let before = model.session.value?.blocks.count
        state.pick(key: "one", text: "Ship? Today", ticked: true)
        XCTAssertEqual(state.text, live + "\nShip? Today")
        XCTAssertEqual(field.text, state.text)
        XCTAssertEqual(model.draft(sessionId: chat.sessionId), state.text)
        XCTAssertEqual(model.session.value?.blocks.count, before)
        XCTAssertFalse(field.isFirstResponder)
        state.pick(key: "one", text: "Ship? Today", ticked: false)
        XCTAssertEqual(field.text, live)

        state.pick(key: "one", text: "Ship? Today", ticked: true)
        state.send()
        XCTAssertEqual(state.text, "")
        XCTAssertEqual(state.picks.ticked.value["one"]?.boolValue, true)
        field.text = "Ship? Today"
        state.textViewDidChange(field)
        state.pick(key: "one", text: "Ship? Today", ticked: false)
        XCTAssertEqual(state.text, "Ship? Today")
        _ = model.back()
        state.pick(key: "two", text: "Wait", ticked: true)
        XCTAssertNil(state.picks.ticked.value["two"])
        XCTAssertEqual(state.text, "Ship? Today")
    }

    @MainActor func testPicksAndCustomAnswers()
    {
        var answers = QuestionAnswers()
        answers.pick("red", for: "a", multiple: false)
        answers.pick("blue", for: "a", multiple: false)
        answers.pick("blue", for: "a", multiple: false)
        answers.pick("x", for: "b", multiple: true)
        answers.pick("y", for: "b", multiple: true)
        XCTAssertEqual(answers.picks, ["a": ["blue"], "b": ["x", "y"]])
        answers.pick("x", for: "b", multiple: true)
        answers.pick("y", for: "b", multiple: true)
        answers.typed = ["a": "  ", "b": "  custom \n"]
        XCTAssertEqual(answers.picks, ["a": ["blue"]])
        XCTAssertEqual(answers.custom, ["b": "custom"])
    }

    @MainActor func testDismissalAndButtonRaceAnswersOnce() async
    {
        var answers: [Bool] = []
        func prompt() -> PhonePrompt
        {
            PhonePrompt(discarding: { value in
                answers.append(value.boolValue)
                return KotlinUnit.shared
            })
        }
        let accepted = prompt()
        let dismissal = accepted.dismissed()
        accepted.answer(true)
        let cancelled = prompt()
        await cancelled.dismissed().value
        await cancelled.dismissed().value
        await dismissal.value
        XCTAssertEqual(answers, [true, false])
    }

    @MainActor func testBackWaitsForDestinationRegardlessOfSwipeCallbackOrder() async throws
    {
        for earlyAppearance in [true, false] {
            let model = FakePhoneModel(initialScreen: ScreenProjects.shared, initialLink: LinkOnline.shared)
            let state = AppState(model: model, launch: Speed("test"))
            let project = try XCTUnwrap(model.feed.value.projects.first { $0.project.name == "monocode" })
            state.open(project)
            try await wait { state.path.count == 1 }
            let summary = try XCTUnwrap(model.sessions.value?.first)
            state.open(summary)
            try await wait { state.path.count == 2 }
            state.appeared(depth: 2)
            if earlyAppearance { state.appeared(depth: 1) }
            state.back(from: 2)
            state.back(from: 2)
            try await wait { state.path.count == 1 }
            state.back(from: 2)
            if !earlyAppearance {
                state.back(from: 1)
                state.appeared(depth: 1)
            }
            XCTAssertTrue(model.screen.value is ScreenSessions)
            state.open(summary)
            XCTAssertTrue(model.screen.value is ScreenChat)
        }
    }

    @MainActor func testChatFromATabGoesStraightBackToIt() async throws
    {
        let model = FakePhoneModel(initialScreen: ScreenChats.shared, initialLink: LinkOnline.shared)
        let state = AppState(model: model, launch: Speed("test"))
        state.select(.more)
        XCTAssertEqual(state.tab, .more)
        let chat = try XCTUnwrap(model.feed.value.needsYou.first)
        state.open(chat)
        state.open(chat)
        try await wait { state.path.count == 1 }
        XCTAssertEqual(state.chatDepth, 1)
        state.appeared(depth: 1)
        state.back(from: 1)
        try await wait { state.path.isEmpty }
        XCTAssertEqual(state.tab, .more, "Opening a chat doesn't change the tab under it")
    }

    @MainActor func testMachinesPageOpensOverATabAndLeavesItAlone() async throws
    {
        let model = FakePhoneModel(initialScreen: ScreenChats.shared, initialLink: LinkOnline.shared)
        let state = AppState(model: model, launch: Speed("test"))
        state.openMachines()
        XCTAssertEqual(state.path, [.machines])
        state.appeared(depth: 1)
        state.back(from: 1)
        XCTAssertEqual(state.path, [])
        XCTAssertTrue(model.screen.value is ScreenChats)
        XCTAssertEqual(state.tab, .chats)
    }

    @MainActor private func wait(until done: () -> Bool) async throws
    {
        let deadline = ContinuousClock.now + .seconds(2)
        while !done() && ContinuousClock.now < deadline {
            await Task.yield()
        }
        XCTAssertTrue(done())
    }
}
