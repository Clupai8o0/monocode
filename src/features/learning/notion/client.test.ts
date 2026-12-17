import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { notionClearToken, notionSetToken, notionStatus, tauriNotionTransport } from "./client";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("uses the token only in the set command", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ connected: true }).mockResolvedValueOnce({ connected: true })
    .mockResolvedValueOnce({ status: 200, body: {} }).mockResolvedValueOnce({ connected: false });
  expect(await notionSetToken("fake")).toEqual({ connected: true });
  expect(await notionStatus()).toEqual({ connected: true });
  const request = { method: "POST", path: "/v1/search", body: {} } as const;
  expect(await tauriNotionTransport(request)).toEqual({ status: 200, body: {} });
  expect(await notionClearToken()).toEqual({ connected: false });
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ["notion_set_token", { token: "fake" }],
    ["notion_status"],
    ["notion_request", request],
    ["notion_clear_token"],
  ]);
});
