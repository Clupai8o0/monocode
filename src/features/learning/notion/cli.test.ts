import { afterEach, expect, it, vi } from "vitest";
import { FakeNotion } from "./fakeNotion";
import type { NotionRequest } from "./api";

const originalArgs = process.argv;
const originalExitCode = process.exitCode;
const pack = "src/features/learning/model/__fixtures__/demo-pack.json";
const parent = "https://notion.so/Demo-0123456789abcdef0123456789abcdef";

afterEach(() => {
  process.argv = originalArgs;
  process.exitCode = originalExitCode;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function run(fake: FakeNotion, ...args: string[])
{
  vi.resetModules();
  vi.stubEnv("NOTION_TOKEN", "fake-test-token");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const response = await fake.transport({
      method: init.method as NotionRequest["method"], path: pathname + search,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Response.json(response.body, { status: response.status });
  });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  process.argv = [...originalArgs.slice(0, 2), ...args];
  await import("../../../../scripts/learn-notion-setup");
  return { stdout: log.mock.calls.flat(), stderr: errors.mock.calls.flat() };
}

it("runs setup from a URL and repeats by database ID without writing or exposing the token", async () => {
  const fake = new FakeNotion();
  const options = ["--pack", pack, "--pack", pack, "--start", "2026-12-19", "--per-week", "2"];
  const first = await run(fake, "--parent", parent, ...options);
  const [databaseId] = fake.databases.keys();
  expect(first).toEqual({
    stdout: [`Database id: ${databaseId}`, "Created: database, view:This week, view:Board, view:By pack",
      "Rows created: 3. Scheduled: 3."],
    stderr: [],
  });
  vi.clearAllMocks();
  const second = await run(fake, "--database", databaseId, ...options);
  expect(second).toEqual({
    stdout: [`Database id: ${databaseId}`, "Created: nothing", "Rows created: 0. Scheduled: 0."],
    stderr: [],
  });
});

it("validates the schedule before it can create a database", async () => {
  const fake = new FakeNotion();
  const { stderr } = await run(fake, "--parent", parent, "--pack", pack, "--start", "2026-02-30", "--per-week", "2");
  expect(stderr[0]).toContain("start date");
  expect(process.exitCode).toBe(1);
  expect(fake.calls).toHaveLength(0);
});
