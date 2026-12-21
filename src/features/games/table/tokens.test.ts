import { describe, expect, it } from "vitest";
import { chipsInPlay, formatTokens, rivalLine, rivalShares } from "./tokens";

describe("tokens", () => {
  it("lets one card game at a time have chips in play", () => {
    expect(chipsInPlay.claim("poker")).toBe(true);
    expect(chipsInPlay.claim("poker")).toBe(true);
    expect(chipsInPlay.claim("blackjack")).toBe(false);
    chipsInPlay.release("blackjack");
    expect(chipsInPlay.claim("blackjack")).toBe(false);
    chipsInPlay.release("poker");
    expect(chipsInPlay.claim("blackjack")).toBe(true);
    chipsInPlay.release("blackjack");
  });

  it("formats amounts", () => {
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(12400)).toBe("12.4k");
    expect(formatTokens(3000)).toBe("3k");
    expect(formatTokens(-1500)).toBe("-1.5k");
  });

  it("says how you stand", () => {
    expect(rivalLine("Codex", 3200)).toBe("you're up 3.2k on Codex");
    expect(rivalLine("Grok", -500)).toBe("you're down 500 to Grok");
    expect(rivalLine("Kimi", 0)).toBe("even with Kimi");
  });

  it("splits your result across who paid for it", () => {
    expect(rivalShares(300, { a: -200, b: -100, c: 50 })).toEqual({ a: 200, b: 100 });
    expect(rivalShares(-300, { a: 200, b: 100, c: -50 })).toEqual({ a: -200, b: -100 });
    expect(rivalShares(0, { a: 10 })).toEqual({});
    expect(rivalShares(25, { a: -25, b: -25, c: 25 })).toEqual({ a: 13, b: 12 });
    expect(rivalShares(-25, { a: 25, b: 25 })).toEqual({ a: -13, b: -12 });
  });
});
