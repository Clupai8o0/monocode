// Copies Mac harness SVGs into the asset catalog as harness-<id>.imageset
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const providers = join(root, "../../src/assets/providers");
const assets = join(root, "MonoCode/Assets.xcassets");
const ids = ["claude", "codex", "cursor", "grok", "opencode", "pi", "omp", "fx", "hermes", "antigravity", "devin"];

for (const id of ids) {
    const folder = join(assets, `harness-${id}.imageset`);
    mkdirSync(folder, { recursive: true });
    cpSync(join(providers, `${id}.svg`), join(folder, `${id}.svg`));
    writeFileSync(join(folder, "Contents.json"), JSON.stringify({
        images: [{ filename: `${id}.svg`, idiom: "universal" }],
        info: { author: "xcode", version: 1 },
        properties: { "preserves-vector-representation": true },
    }, null, 2));
}
