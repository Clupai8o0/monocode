import { describe, expect, it, vi } from "vitest";
import { fetchTransport, notionCall, parseNotionId } from "./api";

const id = "01234567-89ab-cdef-0123-456789abcdef";
const compact = id.replaceAll("-", "");
const view = "a".repeat(32);

describe("parseNotionId", () => {
  it.each([
    compact, " " + id.toUpperCase() + " ",
    `https://www.notion.so/work/Learn-progress-${compact}?v=${view}`,
    `https://team.notion.site/Some-title-${id}/?v=${view}#block`,
    `https://notion.so/?v=${view}&p=${compact}`,
    `https://notion.so/${view}?p=${id}&v=${view}`,
  ])("extracts the page or database from %s", input => {
    expect(parseNotionId(input)).toBe(id);
  });

  it.each(["", "wrong", "x" + compact, `https://notion.so/Home?v=${view}`,
    `https://badnotion.site/${id}`, `https://notion.so.example/${id}`])("rejects %s", input => {
    expect(parseNotionId(input)).toBeNull();
  });
});

it("preserves Notion's error details", async () => {
  const transport = async () => ({ status: 404, body: { code: "object_not_found", message: "Share it" } });
  await expect(notionCall(transport, { method: "GET", path: "/v1/pages" })).rejects
    .toMatchObject({ name: "NotionError", status: 404, code: "object_not_found", message: "Share it" });
});

it("sends JSON and waits for Retry-After, at most three times", async () => {
  const sleep = vi.fn(async () => {});
  const fetcher = vi.fn(async () => Response.json({ code: "limited" }, {
    status: 429, headers: { "Retry-After": "2" },
  }));
  const transport = fetchTransport("test-secret", fetcher, sleep);
  const request = { method: "POST", path: "/v1/search", body: { query: "demo" } } as const;
  expect(await transport(request)).toEqual({ status: 429, body: { code: "limited" } });
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(sleep.mock.calls).toEqual([[2000], [2000], [2000]]);
  expect(fetcher).toHaveBeenCalledWith("https://api.notion.com/v1/search", expect.objectContaining({
    method: "POST", body: JSON.stringify(request.body), headers: {
      Authorization: "Bearer test-secret", "Notion-Version": "2026-03-11", "Content-Type": "application/json",
    },
  }));
  fetcher.mockResolvedValueOnce(Response.json({ id }));
  await expect(notionCall(transport, request)).resolves.toEqual({ id });
});

it("returns the successful response after a rate limit", async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "1" } }))
    .mockResolvedValueOnce(Response.json({ id }));
  const sleep = vi.fn(async () => {});
  const transport = fetchTransport("test-secret", fetcher, sleep);
  await expect(transport({ method: "GET", path: "/v1/users/me" })).resolves.toEqual({ status: 200, body: { id } });
  expect(sleep).toHaveBeenCalledWith(1000);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
