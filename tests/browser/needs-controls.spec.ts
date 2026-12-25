import { expect, test } from "@playwright/test";

// The narrowest rail in fullscreen, the first width with room beside the
// traffic lights, and the default and narrowest, where they sit by Search.
for (const { query, row } of [
  { query: "width=180&fullscreen", row: "Back" },
  { query: "width=236", row: "Back" },
  { query: "width=200", row: "Search" },
  { query: "width=180", row: "Search" },
]) {
  test(`the bell and Tidy fit beside ${row} at ${query}`, async ({ page }, info) => {
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "platform", { value: "MacIntel" }),
    );
    await page.goto(`/tests/browser/needs-controls.html?${query}`);
    const named = (name: RegExp) => page.getByRole("button", { name });
    const bell = named(/^Needs you/);
    const neighbour = named(new RegExp(`^${row}`));
    const middle = async (target: typeof bell) => {
      const box = (await target.boundingBox())!;
      return box.y + box.height / 2;
    };
    await expect(bell).toHaveCount(1);
    // Fullscreen is read after the first paint.
    await expect
      .poll(async () => Math.abs((await middle(bell)) - (await middle(neighbour))))
      .toBeLessThan(2);

    const rail = (await page.locator("nav").boundingBox())!;
    const boxes = [];
    for (const button of [bell, named(/^Tidy/), named(/^Back/), named(/^Toggle Projects/)]) {
      const box = (await button.boundingBox())!;
      boxes.push(box);
      expect(box.x).toBeGreaterThanOrEqual(rail.x + (query.includes("fullscreen") || row === "Search" ? 0 : 78));
      expect(box.x + box.width).toBeLessThanOrEqual(rail.x + rail.width);
      // On top at its own centre, so nothing covers or clips it.
      await button.click({ trial: true });
    }
    expect(boxes[0].x + boxes[0].width).toBeLessThanOrEqual(boxes[1].x);
    if (row === "Back") {
      expect(boxes[1].x + boxes[1].width).toBeLessThanOrEqual(boxes[2].x);
      const slot = page.locator("[data-needs-controls]");
      expect(await slot.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    }
    await page.screenshot({
      path: info.outputPath("strip.png"),
      clip: { x: 0, y: 0, width: rail.width + 40, height: 130 },
    });
  });
}

test("the bell's list stays open at rest and closes when the inset rail slides the bell", async ({ page }) => {
  await page.goto("/tests/browser/needs-controls.html?inset&width=200");
  const bell = page.getByRole("button", { name: /^Needs you/ });
  for (let i = 0; i < 2; i++) {
    const before = (await bell.boundingBox())!.x;
    await bell.click();
    // Tidy's count widens the row without moving the bell.
    if (i === 0) await page.evaluate(() => document.getElementById("grow")!.click());
    await page.waitForTimeout(200);
    await expect(bell).toHaveAttribute("aria-expanded", "true");
    // A shortcut slides it, so no pointer press outside closes the list.
    await page.evaluate(() => document.getElementById("slide")!.click());
    await expect(bell).toHaveAttribute("aria-expanded", "false");
    expect(Math.abs((await bell.boundingBox())!.x - before)).toBeGreaterThan(20);
  }
});
