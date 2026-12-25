import { expect, test, type Locator } from "@playwright/test";

const GAMES = ["Blocks", "Stack", "Pac-man", "Poker", "Sort", "Solitaire", "Chess"];

/** What makes a chip hard to reach: a list that scrolls, or a chip cut off. */
async function measure(chips: Locator)
{
  return chips.evaluate((list) => {
    const box = list.getBoundingClientRect();
    const tabs = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'));
    return {
      scrolls: list.scrollWidth > list.clientWidth || list.scrollHeight > list.clientHeight,
      outside: tabs.filter((tab) => {
        const at = tab.getBoundingClientRect();
        return at.left < box.left || at.right > box.right || at.top < box.top || at.bottom > box.bottom;
      }).map((tab) => tab.textContent),
      clipped: tabs.filter((tab) => tab.scrollWidth > tab.clientWidth).map((tab) => tab.textContent),
      rows: new Set(tabs.map((tab) => tab.offsetTop)).size,
    };
  });
}

test("every game chip shows in the dock, with none off to the side", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/games-chips.html");
  const dock = page.locator(".games-dock");
  const chips = dock.getByRole("tablist", { name: "Games" });
  await expect(chips.getByRole("tab")).toHaveText(GAMES);
  for (const name of GAMES) {
    await expect(chips.getByRole("tab", { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
  expect(await measure(chips)).toEqual({ scrolls: false, outside: [], clipped: [], rows: 2 });
  await dock.screenshot({ path: testInfo.outputPath("dock.png") });

  // The close button lines up with the first row of chips.
  const first = await chips.getByRole("tab", { name: "Blocks" }).boundingBox();
  const close = await dock.getByRole("button", { name: "Close play panel" }).boundingBox();
  expect(close!.y).toBe(first!.y);
  expect(close!.height).toBe(first!.height);

  // Down and up move a row; left and right still walk the whole list.
  await chips.getByRole("tab", { name: "Stack" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(chips.getByRole("tab", { name: "Solitaire" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(chips.getByRole("tab", { name: "Chess" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(chips.getByRole("tab", { name: "Pac-man" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect(chips.getByRole("tab", { name: "Chess" })).toBeFocused();

  // A click on a chip in the second row picks it.
  await chips.getByRole("tab", { name: "Chess" }).click();
  await expect(chips.getByRole("tab", { name: "Chess" })).toHaveAttribute("aria-selected", "true");
  await dock.screenshot({ path: testInfo.outputPath("dock-second-row.png") });
});

test("the Play page keeps its chips on one row when there is room", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/games-chips.html");
  const chips = page.locator("[data-play-page]").getByRole("tablist", { name: "Games" });
  await expect(chips.getByRole("tab")).toHaveText(GAMES);
  expect(await measure(chips)).toEqual({ scrolls: false, outside: [], clipped: [], rows: 1 });
  await page.locator("[data-play-page]").screenshot({ path: testInfo.outputPath("play-page.png") });

  // Narrow, it wraps instead of scrolling.
  await page.setViewportSize({ width: 620, height: 800 });
  const narrow = await measure(chips);
  expect(narrow).toMatchObject({ scrolls: false, outside: [], clipped: [] });
  expect(narrow.rows).toBeGreaterThan(1);
});
