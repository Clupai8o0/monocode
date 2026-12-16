// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  CONTINUE_AUTO_KEY,
  continueElsewhereAuto,
  continueElsewhereTarget,
  setContinueElsewhereAuto,
} from "./continueElsewhere";
import type { HarnessId } from "./session";

const all = () => true;
const room = (map: Partial<Record<HarnessId, boolean | null>>) => (h: HarnessId) =>
  map[h] === undefined ? null : map[h]!;

describe("continueElsewhereTarget", () => {
  it("sends Claude to Codex and Codex to Claude by default", () => {
    expect(continueElsewhereTarget({ from: "claude", client: false, installed: all, hasRoom: room({}) })).toBe("codex");
    expect(continueElsewhereTarget({ from: "codex", client: false, installed: all, hasRoom: room({}) })).toBe("claude");
    expect(continueElsewhereTarget({ from: "cursor", client: false, installed: all, hasRoom: room({}) })).toBe("claude");
  });

  it("skips a harness that is out of room or not installed", () => {
    expect(continueElsewhereTarget({ from: "codex", client: false, installed: all, hasRoom: room({ claude: false }) })).toBe("cursor");
    expect(continueElsewhereTarget({ from: "codex", client: false, installed: (h) => h !== "claude", hasRoom: room({}) })).toBe("cursor");
  });

  it("never continues with a provider the project hides", () => {
    const settings = {
      from: "claude" as const,
      installed: all,
      hidden: (h: HarnessId) => h === "codex",
      hasRoom: room({ codex: true }),
    };
    expect(continueElsewhereTarget({ ...settings, client: false })).toBe("cursor");
    expect(continueElsewhereTarget({ ...settings, client: true })).toBeNull();
  });

  it("prefers a harness known to have room over an unknown one", () => {
    expect(continueElsewhereTarget({ from: "codex", client: false, installed: all, hasRoom: room({ cursor: true }) })).toBe("cursor");
  });

  it("never continues in a project-hidden provider, even as the last option", () => {
    expect(continueElsewhereTarget({
      from: "claude",
      client: false,
      installed: all,
      hidden: (h) => h === "cursor",
      hasRoom: room({ codex: false, cursor: true }),
    })).toBeNull();
  });

  it("keeps client projects on Claude and Codex", () => {
    expect(continueElsewhereTarget({ from: "codex", client: true, installed: all, hasRoom: room({ claude: false }) })).toBeNull();
    expect(continueElsewhereTarget({ from: "claude", client: true, installed: all, hasRoom: room({}) })).toBe("codex");
    expect(continueElsewhereTarget({ from: "cursor", client: true, installed: all, hasRoom: room({}) })).toBe("claude");
  });

  it("offers nothing for harnesses outside the pool", () => {
    expect(continueElsewhereTarget({ from: "opencode" as HarnessId, client: false, installed: all, hasRoom: room({}) })).toBeNull();
  });
});

describe("continueElsewhereAuto", () => {
  beforeEach(() => localStorage.clear());
  it("is off by default and survives a reload", () => {
    expect(continueElsewhereAuto()).toBe(false);
    setContinueElsewhereAuto(true);
    expect(localStorage.getItem(CONTINUE_AUTO_KEY)).toBe("1");
    expect(continueElsewhereAuto()).toBe(true);
    setContinueElsewhereAuto(false);
    expect(continueElsewhereAuto()).toBe(false);
  });
});

describe("roomFrom", () => {
  it("lets Cursor continue once its exhausted Auto cycle resets", async () => {
    const { roomFrom } = await import("./continueElsewhere");
    const roomAt = (resetsAt: number | null) => roomFrom({
      headrooms: [],
      quotaUntil: undefined,
      cursorBars: [{ label: "Auto", usedPercent: 100, resetsAt }],
      now: 1000,
    });
    expect(roomAt(999)).toBe(true);
    expect(roomAt(1000)).toBe(true);
    expect(roomAt(1001)).toBe(false);
    expect(roomAt(null)).toBe(false);
  });

  it("knows room from headroom, a used-up harness, and Cursor's plan bars", async () => {
    const { roomFrom } = await import("./continueElsewhere");
    expect(roomFrom({ headrooms: [null, 0.8], quotaUntil: undefined })).toBe(true);
    expect(roomFrom({ headrooms: [0, 0], quotaUntil: null })).toBe(false);
    expect(roomFrom({ headrooms: [null], quotaUntil: undefined })).toBe(null);
    expect(roomFrom({ headrooms: [], quotaUntil: undefined, cursorBars: [{ label: "Auto", usedPercent: 100 }, { label: "API", usedPercent: 40 }] })).toBe(false);
    expect(roomFrom({ headrooms: [], quotaUntil: undefined, cursorBars: [{ label: "Auto", usedPercent: 40 }, { label: "API", usedPercent: 100 }] })).toBe(true);
  });
});

describe("auto handoff memory", () => {
  it("keeps tried sessions across a reload", async () => {
    const { loadAutoHandoffTried, saveAutoHandoffTried } = await import("./continueElsewhere");
    saveAutoHandoffTried(new Set(["a", "b"]));
    expect([...loadAutoHandoffTried()]).toEqual(["a", "b"]);
  });
});
