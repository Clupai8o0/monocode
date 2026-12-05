import { describe, expect, it } from "vitest";
import {
  appendSteerUser,
  stopStreaming,
} from "../../../integrations/harness/core/apply";
import { TurnNotReadyError } from "../../../integrations/harness/core/types";
import type { NoteComposerCard } from "../../notes";
import type { HandoffComposerCard } from "./handoff";
import { canDispatchQueuedHead } from "./messageQueue";
import { newSession, type Attachment, type Session } from "./session";
import { fallbackFailedSteer } from "./steerFallback";

function attachment(id: string): Attachment {
  return {
    id,
    name: `${id}.png`,
    mimeType: "image/png",
    kind: "image",
    size: 42,
    data: "abc",
  };
}

function startedSession(): Session {
  return {
    ...newSession("claude", "/tmp/project"),
    busy: true,
    turnReady: true,
    blocks: [
      { id: "u1", role: "user", text: "first turn", startedAt: 100 },
      { id: "a1", role: "assistant", text: "short reply" },
    ],
  };
}

describe("fallbackFailedSteer", () => {
  it("removes only the steer user row and places the message at the head of an active queue", () => {
    const existing = { id: "queued-1", text: "later", attachments: [] };
    const before: Session = {
      ...startedSession(),
      queuedMessages: [existing],
      queueStatus: "active",
    };
    const steered = appendSteerUser(before, "follow up");
    const steerBlockId = steered.blocks[steered.blocks.length - 1]!.id;
    // Another block arriving after the steer must remain intact.
    const withTrailing: Session = {
      ...steered,
      blocks: [
        ...steered.blocks,
        { id: "a2", role: "assistant", text: "final line" },
      ],
    };

    const recovered = fallbackFailedSteer(
      withTrailing,
      {
        blockId: steerBlockId,
        text: "follow up",
        attachments: [],
        intent: "default",
      },
      new TurnNotReadyError("No active turn to steer"),
    );

    expect(recovered).not.toBeNull();
    expect(recovered!.blocks.map((block) => block.id)).toEqual([
      "u1",
      "a1",
      "a2",
    ]);
    expect(recovered!.queueStatus).toBe("active");
    expect(recovered!.turnReady).toBe(false);
    expect(recovered!.queuedMessages).toHaveLength(2);
    expect(recovered!.queuedMessages![0]).toMatchObject({
      text: "follow up",
      attachments: [],
      intent: "default",
    });
    expect(recovered!.queuedMessages![1]).toBe(existing);
  });

  it("keeps attachments, noteCard, handoffCard, intent, and appRequestId", () => {
    const file = attachment("img-1");
    const noteCard: NoteComposerCard = {
      id: "note-1",
      slug: "spec",
      title: "Spec",
      body: "Details",
    };
    const handoffCard: HandoffComposerCard = {
      from: "claude",
      to: "codex",
      brief: "Carry on",
    };
    const steered = appendSteerUser(startedSession(), "ship it", [file], {
      appRequestId: "app-req-42",
    });
    const steerBlockId = steered.blocks[steered.blocks.length - 1]!.id;

    const recovered = fallbackFailedSteer(
      steered,
      {
        blockId: steerBlockId,
        text: "ship it",
        attachments: [file],
        noteCard,
        handoffCard,
        intent: "build",
        appRequestId: "app-req-42",
      },
      new TurnNotReadyError("No active turn to steer"),
    );

    expect(recovered).not.toBeNull();
    expect(recovered!.queuedMessages).toEqual([
      {
        id: "app-req-42",
        missedSteer: Number.MAX_SAFE_INTEGER,
        appRequestId: "app-req-42",
        text: "ship it",
        attachments: [file],
        noteCard,
        handoffCard,
        intent: "build",
      },
    ]);
  });

  it("is immediately dispatchable when the turn already finished before steer rejected", () => {
    const steered = appendSteerUser(startedSession(), "next step");
    const steerBlockId = steered.blocks[steered.blocks.length - 1]!.id;
    const finished = stopStreaming(steered);
    expect(finished.busy).toBe(false);

    const recovered = fallbackFailedSteer(
      finished,
      {
        blockId: steerBlockId,
        text: "next step",
        attachments: [],
      },
      new TurnNotReadyError("No active turn to steer"),
    );

    expect(recovered).not.toBeNull();
    expect(recovered!.busy).toBe(false);
    expect(recovered!.blocks.map((block) => block.id)).toEqual(["u1", "a1"]);
    expect(canDispatchQueuedHead(recovered!)).toBe(true);
  });

  it("waits while still busy and becomes dispatchable once the turn settles", () => {
    const steered = appendSteerUser(startedSession(), "next step");
    const steerBlockId = steered.blocks[steered.blocks.length - 1]!.id;

    const recovered = fallbackFailedSteer(
      steered,
      {
        blockId: steerBlockId,
        text: "next step",
        attachments: [],
      },
      new TurnNotReadyError("No active turn to steer"),
    );

    expect(recovered).not.toBeNull();
    expect(canDispatchQueuedHead(recovered!)).toBe(false);
    expect(canDispatchQueuedHead(stopStreaming(recovered!))).toBe(true);
  });

  it("does not convert non-TurnNotReadyError failures", () => {
    const steered = appendSteerUser(startedSession(), "follow up");
    const steerBlockId = steered.blocks[steered.blocks.length - 1]!.id;

    expect(
      fallbackFailedSteer(
        steered,
        { blockId: steerBlockId, text: "follow up", attachments: [] },
        new Error("Transport closed"),
      ),
    ).toBeNull();
    expect(
      fallbackFailedSteer(
        steered,
        { blockId: steerBlockId, text: "follow up", attachments: [] },
        "No active turn to steer",
      ),
    ).toBeNull();
  });
  it("keeps a queue paused by Stop paused, with the message at its head", () => {
    const before: Session = {
      ...startedSession(),
      busy: false,
      queuedMessages: [{ id: "held", text: "held", attachments: [] }],
      queueStatus: "paused",
    };
    const recovered = fallbackFailedSteer(
      before,
      { text: "late", attachments: [], appRequestId: "late-1" },
      new TurnNotReadyError("No active turn to steer"),
    );
    expect(recovered!.queueStatus).toBe("paused");
    expect(recovered!.queuedMessages!.map((m) => m.id)).toEqual([
      "late-1",
      "held",
    ]);
    expect(canDispatchQueuedHead(recovered!)).toBe(false);
  });
  it("keeps two missed steers in the order they were sent", () => {
    const err = new TurnNotReadyError("No active turn to steer");
    const base: Session = {
      ...startedSession(),
      busy: false,
      queuedMessages: [{ id: "older", text: "older", attachments: [] }],
    };
    const a = fallbackFailedSteer(
      base,
      { text: "A", attachments: [], appRequestId: "a" },
      err,
    )!;
    const b = fallbackFailedSteer(
      a,
      { text: "B", attachments: [], appRequestId: "b" },
      err,
    )!;
    expect(b.queuedMessages!.map((m) => m.id)).toEqual(["a", "b", "older"]);
  });

  it("holds the message under Resume when Stop came while it was on its way", () => {
    const recovered = fallbackFailedSteer(
      { ...startedSession(), busy: false, queuedMessages: [] },
      { text: "late", attachments: [] },
      new TurnNotReadyError("No active turn to steer"),
      { pause: true },
    )!;
    expect(recovered.queueStatus).toBe("paused");
    expect(canDispatchQueuedHead(recovered)).toBe(false);
    expect(recovered.queuedMessages!.map((m) => m.text)).toEqual(["late"]);
  });
  it("orders missed steers by send order when a later one fails first", () => {
    const err = new TurnNotReadyError("No active turn to steer");
    const base: Session = {
      ...startedSession(),
      busy: false,
      queuedMessages: [{ id: "older", text: "older", attachments: [] }],
    };
    const b = fallbackFailedSteer(
      base,
      { text: "B", attachments: [], appRequestId: "b", seq: 2 },
      err,
    )!;
    const a = fallbackFailedSteer(
      b,
      { text: "A", attachments: [], appRequestId: "a", seq: 1 },
      err,
    )!;
    expect(a.queuedMessages!.map((m) => m.id)).toEqual(["a", "b", "older"]);
  });
});
