// Copies Mac harness SVGs into the asset catalog as harness-<id>.imageset.
// Xcode drops oklch colours, masks and blurs, so Chrome draws the two marks that use them as PNGs.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const providers = join(root, "../../src/assets/providers");
const assets = join(root, "MonoCode/Assets.xcassets");
const ids = ["claude", "codex", "cursor", "grok", "opencode", "pi", "omp", "fx", "hermes", "antigravity", "devin"];

const drawn = new Set(["omp", "antigravity"]);
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function draw(svg, png)
{
    const work = mkdtempSync(join(tmpdir(), "harness-"));
    const page = join(work, "page.html");
    writeFileSync(page, `<style>body{margin:0}svg{display:block;width:192px;height:192px}</style>${readFileSync(svg, "utf8")}`);
    execFileSync(chrome, ["--headless", "--disable-gpu", `--user-data-dir=${join(work, "profile")}`, "--hide-scrollbars",
        "--default-background-color=00000000", "--window-size=192,192", `--screenshot=${png}`, `file://${page}`],
    { stdio: "ignore", timeout: 60000 });
    rmSync(work, { recursive: true, force: true });
}

for (const id of ids) {
    const folder = join(assets, `harness-${id}.imageset`);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    if (drawn.has(id)) {
        draw(join(providers, `${id}.svg`), join(folder, `${id}@3x.png`));
        writeFileSync(join(folder, "Contents.json"), JSON.stringify({
            images: [{ filename: `${id}@3x.png`, idiom: "universal", scale: "3x" }],
            info: { author: "xcode", version: 1 },
        }, null, 2));
        continue;
    }
    cpSync(join(providers, `${id}.svg`), join(folder, `${id}.svg`));
    writeFileSync(join(folder, "Contents.json"), JSON.stringify({
        images: [{ filename: `${id}.svg`, idiom: "universal" }],
        info: { author: "xcode", version: 1 },
        properties: { "preserves-vector-representation": true },
    }, null, 2));
}
