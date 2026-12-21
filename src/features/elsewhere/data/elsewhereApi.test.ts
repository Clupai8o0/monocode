import { invoke } from "@tauri-apps/api/core";
import { expect, it, vi } from "vitest";
import { listElsewhere, readElsewhere } from "./elsewhereApi";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("sends camelCase command arguments and an explicit first-page cursor", async () => {
  const projects = [{ projectId: "/p", cwd: "/p" }];
  const ownIds = ["mine"];
  await listElsewhere(projects, ["/p"], ownIds);
  expect(invoke).toHaveBeenCalledWith("elsewhere_list", { projects, only: ["/p"], ownIds });
  for (const before of [undefined, 125]) {
    await readElsewhere(projects, "/p", "external", before, 60, ownIds);
    expect(invoke).toHaveBeenLastCalledWith("elsewhere_read", {
      projects, projectId: "/p", sessionId: "external", before: before ?? null, limit: 60, ownIds,
    });
  }
});
