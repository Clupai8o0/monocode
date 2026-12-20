// Deletes and rewrites a built site's folder ten times, as a site build does.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";

const page = process.argv[2];
if (!page?.endsWith(".html")) {
  throw new Error("usage: rebuild-page.mjs PAGE.html");
}
for (let round = 1; round <= 10; round++) {
  rmSync(dirname(page), { recursive: true, force: true });
  await setTimeout(120);
  mkdirSync(dirname(page), { recursive: true });
  writeFileSync(page, "<!doctype html><h1>Half writ");
  await setTimeout(60);
  writeFileSync(
    page,
    `<!doctype html><link rel="stylesheet" href="../../../assets/site.css"><h1>Build ${round}</h1>
<script>addEventListener("load", function () { parent.postMessage("smoke:build ${round} " + getComputedStyle(document.querySelector("h1")).color, "*"); });</script>`,
  );
  writeFileSync(join(dirname(page), "note.txt"), `${round}\n`);
  await setTimeout(round === 10 ? 0 : 150);
}
