import { describe, expect, it } from "vitest";
import { planPathLabel } from "./planPathLabel";

describe("planPathLabel", () => {
  it("shows a path relative to the project", () => {
    expect(planPathLabel("/Users/me/app/docs/plan.md", "/Users/me/app")).toBe(
      "docs/plan.md",
    );
  });

  it("shortens home paths outside the project", () => {
    expect(planPathLabel("/Users/me/other/plan.md", "/Users/me/app")).toBe(
      "~/other/plan.md",
    );
  });

  it.each([
    ["/private/var/work/docs/plan.md", "/var/work"],
    ["/var/work/docs/plan.md", "/private/var/work/"],
  ])("matches macOS aliases for %s and %s", (path, project) => {
    expect(planPathLabel(path, project)).toBe("docs/plan.md");
  });

  it("keeps unrelated absolute paths intact", () => {
    expect(planPathLabel("/private/var/other/plan.md", "/var/work")).toBe(
      "/private/var/other/plan.md",
    );
    expect(planPathLabel("/privateer/docs/plan.md", "/er")).toBe(
      "/privateer/docs/plan.md",
    );
  });
});
