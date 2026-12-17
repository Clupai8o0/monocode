import { beforeEach, describe, expect, it } from "vitest";
import {
  PICKER_CATALOG_TTL_MS,
  resetPickerCatalogRefreshes,
  takeStaleCatalogs,
} from "./modelSource";

describe("picker catalog refresh", () => {
  beforeEach(() => {
    resetPickerCatalogRefreshes();
  });

  it("forces the first open so a launch-time catalog is re-read", () => {
    expect(takeStaleCatalogs(["codex"], 1_000)).toEqual({
      stale: ["codex"],
      fresh: [],
    });
  });

  it("skips a forced re-read inside the window and forces again after it", () => {
    takeStaleCatalogs(["codex"], 1_000);
    expect(takeStaleCatalogs(["codex", "claude"], 2_000)).toEqual({
      stale: ["claude"],
      fresh: ["codex"],
    });
    expect(
      takeStaleCatalogs(["codex"], 1_000 + PICKER_CATALOG_TTL_MS),
    ).toEqual({ stale: ["codex"], fresh: [] });
  });

  it("counts a harness listed twice once", () => {
    expect(takeStaleCatalogs(["codex", "codex"], 1_000).stale).toEqual([
      "codex",
    ]);
  });
});
