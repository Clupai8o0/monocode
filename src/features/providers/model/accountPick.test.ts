import { describe, expect, it } from "vitest";
import {
  DEFAULT_LEAD_FLOOR,
  pickAccount,
  planRank,
  planShortName,
  type PickCandidate,
} from "./accountPick";

const c = (
  id: string,
  plan: string | null,
  headroom: number | null,
  extra: Partial<PickCandidate> = {},
): PickCandidate => ({ id, label: id, plan, headroom, ...extra });

describe("accounts resetting soon", () => {
  const now = 1_800_000_000_000;
  const burnUntil = now + 14 * 3_600_000;
  it.each(["lead", "worker"] as const)("prefers the soonest in the room group for %s", (role) => {
    const candidates = [
      c("other", "Max", 99), c("later", "Pro", 70, { burnUntil: burnUntil + 1 }),
      c("first", "Ultra", 43, { burnUntil }), c("low", "Free", 10, { burnUntil: burnUntil - 1 }),
    ];
    expect(pickAccount({ provider: "claude", candidates, role, now })).toEqual({
      id: "first", chip: "Ultra · resets in 14h",
      reason: "Auto picked Ultra: 43% left and it resets in 14h.",
    });
  });

  it("still excludes blocked and excluded logins", () => {
    const candidates = [
      c("skip", "Ultra", 99, { burnUntil }), c("blocked", "Max", 99, { burnUntil, blocked: true }),
      c("ok", "Pro", 70),
    ];
    expect(pickAccount({ provider: "claude", candidates, role: "lead", exclude: ["skip"], now })?.id).toBe("ok");
  });
});

describe("planRank", () => {
  it.each([
    ["Ultra", 1],
    ["Max 20x", 2],
    ["max_20x", 2],
    ["max-20x", 2],
    ["Max 5x", 3],
    ["Max", 4],
    ["Team", 5],
    ["Enterprise", 5],
    ["Pro", 6],
    ["Free", 9],
    ["  ULTRA ", 1],
  ])("claude %s -> %i", (plan, rank) => {
    expect(planRank("claude", plan)).toBe(rank);
  });

  it.each([
    ["Pro", 1],
    ["Pro Lite", 2],
    ["prolite", 2],
    ["PRO LITE", 2],
    ["pro_lite", 2],
    ["Plus", 3],
    ["Team", 4],
    ["Business", 4],
    ["Enterprise", 4],
    ["Free", 9],
  ])("codex %s -> %i", (plan, rank) => {
    expect(planRank("codex", plan)).toBe(rank);
  });

  it("ranks unknown, missing and devin plans 7", () => {
    expect(planRank("claude", "Mystery")).toBe(7);
    expect(planRank("claude", null)).toBe(7);
    expect(planRank("codex", undefined)).toBe(7);
    expect(planRank("codex", "")).toBe(7);
    expect(planRank("devin", "Pro")).toBe(7);
  });
});

describe("planShortName", () => {
  it("title-cases words and keeps tiers lower-case", () => {
    expect(planShortName("max 20x")).toBe("Max 20x");
    expect(planShortName("pro lite")).toBe("Pro Lite");
    expect(planShortName("ULTRA")).toBe("Ultra");
    expect(planShortName("  max_20X ")).toBe("Max 20x");
  });

  it("returns null for missing or blank", () => {
    expect(planShortName(null)).toBeNull();
    expect(planShortName(undefined)).toBeNull();
    expect(planShortName("   ")).toBeNull();
  });
});

describe("pickAccount", () => {
  const pick = (
    role: "lead" | "worker",
    candidates: PickCandidate[],
    extra: { floor?: number; exclude?: string[] } = {},
  ) => pickAccount({ provider: "claude", candidates, role, ...extra });

  it("lead takes the best plan with room", () => {
    expect(pick("lead", [c("u", "Ultra", 50), c("p", "Pro", 90)])).toEqual({
      id: "u",
      chip: "Ultra · lead",
      reason: "Auto picked Ultra as the lead.",
    });
  });

  it("lead leaves a low Ultra", () => {
    expect(pick("lead", [c("u", "Ultra", 8), c("p", "Pro", 90)])).toEqual({
      id: "p",
      chip: "Pro · Ultra at 8%",
      reason: "Auto picked Pro: Ultra has 8% left.",
    });
  });

  it("worker takes the lowest plan with room", () => {
    const r = pick("worker", [c("u", "Ultra", 90), c("p", "Pro", 60)]);
    expect(r?.id).toBe("p");
    expect(r?.chip).toBe("Pro · worker");
  });

  it("worker moves up when the low plan is nearly out", () => {
    const r = pick("worker", [c("u", "Ultra", 90), c("p", "Pro", 5)]);
    expect(r?.id).toBe("u");
    expect(r?.chip).toBe("Ultra · Pro at 5%");
  });

  it("treats headroom == floor as low and floor + 0.1 as room", () => {
    const atFloor = pick("lead", [
      c("u", "Ultra", DEFAULT_LEAD_FLOOR),
      c("p", "Pro", 50),
    ]);
    expect(atFloor?.id).toBe("p");
    const above = pick("lead", [
      c("u", "Ultra", DEFAULT_LEAD_FLOOR + 0.1),
      c("p", "Pro", 50),
    ]);
    expect(above?.id).toBe("u");
  });

  it("honours a custom floor", () => {
    const list = [c("u", "Ultra", 30), c("p", "Pro", 90)];
    expect(pick("lead", list)?.id).toBe("u");
    expect(pick("lead", list, { floor: 40 })?.id).toBe("p");
  });

  it("ranks unknown headroom after room and before low", () => {
    expect(
      pick("lead", [c("u", "Ultra", 5), c("m", "Max", null), c("p", "Pro", 90)])
        ?.id,
    ).toBe("p");
    expect(
      pick("lead", [c("u", "Ultra", 5), c("m", "Max", null)])?.id,
    ).toBe("m");
  });

  it("explains an ideal account whose usage is unknown", () => {
    const r = pick("lead", [c("u", "Ultra", null), c("p", "Pro", 90)]);
    expect(r?.id).toBe("p");
    expect(r?.chip).toBe("Pro · Ultra usage unknown");
    expect(r?.reason).toBe("Auto picked Pro: Ultra usage is unknown.");
  });

  it("picks the most headroom when all are low", () => {
    const r = pick("lead", [c("u", "Ultra", 3), c("p", "Pro", 10)]);
    expect(r?.id).toBe("p");
    expect(pick("worker", [c("u", "Ultra", 10), c("p", "Pro", 3)])?.id).toBe(
      "u",
    );
  });

  it("never picks blocked or excluded accounts", () => {
    const list = [
      c("u", "Ultra", 90, { blocked: true }),
      c("m", "Max", 90),
      c("p", "Pro", 90),
    ];
    expect(pick("lead", list)?.id).toBe("m");
    expect(pick("lead", list, { exclude: ["m"] })?.id).toBe("p");
  });

  it("returns null when nothing is eligible", () => {
    expect(pick("lead", [])).toBeNull();
    expect(pick("lead", [c("u", "Ultra", 90, { blocked: true })])).toBeNull();
    expect(pick("lead", [c("u", "Ultra", 90)], { exclude: ["u"] })).toBeNull();
  });

  it("keeps input order on ties", () => {
    expect(pick("lead", [c("a", "Pro", 50), c("b", "Pro", 50)])?.id).toBe("a");
    expect(pick("worker", [c("a", "Pro", 50), c("b", "Pro", 50)])?.id).toBe(
      "a",
    );
  });

  it("rounds headroom for display", () => {
    const r = pick("lead", [c("u", "Ultra", 7.6), c("p", "Pro", 90)]);
    expect(r?.chip).toBe("Pro · Ultra at 8%");
    expect(r?.reason).toBe("Auto picked Pro: Ultra has 8% left.");
  });

  it("falls back to the label when there is no plan", () => {
    const r = pick("lead", [c("x", null, 50, { label: "cx" })]);
    expect(r?.chip).toBe("cx · lead");
  });

  it("codex: Pro Lite beats Plus and Free for a lead", () => {
    const r = pickAccount({
      provider: "codex",
      role: "lead",
      candidates: [
        c("f", "Free", 90),
        c("pl", "Plus", 90),
        c("lite", "Pro Lite", 90),
      ],
    });
    expect(r?.id).toBe("lite");
  });

  it("codex: Free is picked first for a worker", () => {
    const r = pickAccount({
      provider: "codex",
      role: "worker",
      candidates: [
        c("lite", "Pro Lite", 90),
        c("pl", "Plus", 90),
        c("f", "Free", 90),
      ],
    });
    expect(r?.id).toBe("f");
    expect(r?.chip).toBe("Free · worker");
  });
});
