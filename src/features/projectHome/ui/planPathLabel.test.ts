import { describe, expect, it } from "vitest";
import { planPathLabel } from "./planPathLabel";

describe("planPathLabel", () => {
  it("shows a path relative to the project", () => {
    expect(
      planPathLabel("/Users/me/app/docs/plan.md", "/Users/me/app"),
    ).toBe("docs/plan.md");
  });

  it("shortens home paths outside the project", () => {
    expect(planPathLabel("/Users/me/other/plan.md", "/Users/me/app")).toBe(
      "~/other/plan.md",
    );
  });
});