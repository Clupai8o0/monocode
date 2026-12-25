import { expect, test, type Page } from "@playwright/test";

// The project rail shows a check on a project when one of its chats finished
// and has not been opened. These checks drive real turn starts and ends
// through the workspace store on the full-app fixture page.
//
// Not covered here: a session another session starts in the background
// (sessions.start). The fixture seeds sessions straight into the window.

type WorkspaceFixture = Window & {
  workspaceHasStore: () => boolean;
  workspaceBeginStreams: () => void;
  workspaceFinishStreams: () => void;
  workspaceFinishStream: (sessionId: string) => void;
};

const OPEN_PROJECT = "/fixture/project";
const OTHER_PROJECT = "/fixture/other";

const row = (page: Page, path: string) =>
  page.locator(`[data-project-path="${path}"]`);

async function openWorkspace(page: Page) {
  await page.goto("/tests/browser/workspace-performance.html?otherProject");
  await expect(
    page.locator('[data-session-drop="workspace-session-0"]'),
  ).toBeVisible({ timeout: 60_000 });
  // A disposable tab lets the fixture capture the real workspace store.
  await page.keyboard.press("Meta+t");
  await page.waitForFunction(() =>
    (window as WorkspaceFixture).workspaceHasStore?.(),
  );
  await page.keyboard.press("Meta+w");
}

async function runTurnEverywhere(page: Page) {
  await page.evaluate(() =>
    (window as WorkspaceFixture).workspaceBeginStreams(),
  );
  await page.waitForTimeout(400);
  await page.evaluate(() =>
    (window as WorkspaceFixture).workspaceFinishStreams(),
  );
}

test("the fixture shows both projects on the rail", async ({ page }) => {
  await openWorkspace(page);
  await expect(row(page, OPEN_PROJECT)).toHaveCount(1);
  await expect(row(page, OTHER_PROJECT)).toHaveCount(1);
});

test("control: a turn ending in the open project ticks its row", async ({
  page,
}) => {
  await openWorkspace(page);
  await runTurnEverywhere(page);
  await expect(
    row(page, OPEN_PROJECT).locator("[data-project-done]"),
  ).toHaveCount(1, { timeout: 10_000 });
});

test("a turn ending in a project that is not open ticks its row", async ({
  page,
}) => {
  await openWorkspace(page);
  await runTurnEverywhere(page);
  await expect(
    row(page, OTHER_PROJECT).locator("[data-project-done]"),
  ).toHaveCount(1, { timeout: 10_000 });
});

test("leaving a project while its chats work ticks it when they end", async ({
  page,
}) => {
  await openWorkspace(page);
  await page.evaluate(() =>
    (window as WorkspaceFixture).workspaceBeginStreams(),
  );
  await page.waitForTimeout(400);
  // Walk away to the other project, as a person does while work runs.
  await row(page, OTHER_PROJECT).locator("button").first().click();
  await page.waitForTimeout(600);
  await page.evaluate(() =>
    (window as WorkspaceFixture).workspaceFinishStreams(),
  );
  // All six chats of the project left behind ended unseen.
  await expect(
    row(page, OPEN_PROJECT).locator("[data-project-done]"),
  ).toHaveAttribute("data-project-done", "6", { timeout: 10_000 });
});

test("a chat ending while others in its project still work ticks the row", async ({
  page,
}) => {
  await openWorkspace(page);
  await page.evaluate(() =>
    (window as WorkspaceFixture).workspaceBeginStreams(),
  );
  await page.waitForTimeout(400);
  await page.evaluate(() =>
    (window as WorkspaceFixture).workspaceFinishStream("workspace-session-3"),
  );
  const open = row(page, OPEN_PROJECT);
  // Five chats are still working, and the one that ended shows as done.
  await expect(open.locator("[data-project-working]")).toHaveCount(1);
  await expect(open.locator("[data-project-done]")).toHaveAttribute(
    "data-project-done",
    "1",
    { timeout: 10_000 },
  );
});
