import { describe, expect, it } from "vitest";
import {
  expandRepo,
  assertSmokeDataPath,
  parseSmokeArgs,
  smokeDataPaths,
} from "../../../scripts/smoke-lib.mjs";

describe("smoke runner helpers", () => {
  it("refuses deleting paths that are not smoke data", () => {
    expect(() => assertSmokeDataPath("/tmp/com.monocode.next")).toThrow(
      /refusing unsafe data path/,
    );
    expect(() =>
      assertSmokeDataPath("/Users/me/Library/Caches/com.monocode.smoke"),
    ).not.toThrow();
  });

  it("parses runner flags", () => {
    expect(
      parseSmokeArgs([
        "tests/smoke/hello.json",
        "--out",
        "/tmp/proof",
        "--keep-data",
      ]),
    ).toEqual({
      scriptPath: "tests/smoke/hello.json",
      outDir: "/tmp/proof",
      noBuild: false,
      keepData: true,
      realAgents: false,
      project: undefined,
    });
  });

  it("lists smoke data directories under the home folder", () => {
    const paths = smokeDataPaths("/Users/demo");
    expect(paths.every((path) => path.endsWith("com.monocode.smoke"))).toBe(
      true,
    );
    expect(paths).toHaveLength(3);
  });
});

describe("expandRepo", () => {
  it("fills the repo path and refuses paths that need escaping", () => {
    expect(expandRepo('{"p":"{{repo}}/a"}', "/x/y")).toBe('{"p":"/x/y/a"}');
    expect(expandRepo("{{repoName}}", "/x/y")).toBe("y");
    expect(() => expandRepo("{{repo}}", '/x/"y')).toThrow(/quotes/);
  });
});
