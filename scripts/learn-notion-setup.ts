import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { parsePack } from "../src/features/learning/model/packs";
import { fetchTransport, parseNotionId } from "../src/features/learning/notion/api";
import { scheduleStart, seedSteps, setupProgressDatabase } from "../src/features/learning/notion/setup";

const help = `Create or update the Learn progress database in Notion.

npm run learn:notion-setup -- (--parent <page URL or id> | --database <URL or id>)
  [--pack <path to pack.json>]... [--start YYYY-MM-DD --per-week N]

Set NOTION_TOKEN to the token for a connection with access to the page or database.
Repeat --pack to seed steps in order. Weeks begin on Monday. Existing dates stay unchanged.`;

async function main()
{
  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h" },
      parent: { type: "string" },
      database: { type: "string" },
      pack: { type: "string", multiple: true },
      start: { type: "string" },
      "per-week": { type: "string" },
    },
  });
  if (values.help) {
    console.log(help);
    return;
  }
  if ((values.parent === undefined) === (values.database === undefined)) {
    throw new Error("Supply exactly one of --parent or --database. See --help.");
  }
  const id = parseNotionId(values.parent ?? values.database ?? "");
  if (!id) {
    throw new Error("Enter a valid Notion page or database URL or id.");
  }
  const token = process.env.NOTION_TOKEN?.trim();
  if (!token) {
    throw new Error("Set NOTION_TOKEN before running setup.");
  }
  const start = values.start;
  const perWeek = values["per-week"] === undefined ? undefined : Number(values["per-week"]);
  scheduleStart(start, perWeek);
  const packs = [];
  for (const file of values.pack ?? []) {
    const result = parsePack(JSON.parse(await readFile(file, "utf8")));
    if ("error" in result) {
      throw new Error(`${file}: ${result.error}`);
    }
    packs.push(result.pack);
  }

  const transport = fetchTransport(token);
  const target = values.parent ? { parentPageId: id } : { databaseId: id };
  const result = await setupProgressDatabase(transport, target);
  console.log(`Database id: ${result.databaseId}`);
  console.log(`Created: ${result.created.join(", ") || "nothing"}`);
  for (const error of result.viewErrors) {
    console.error(`View error: ${error}`);
  }
  if (packs.length) {
    const { created, scheduled } = await seedSteps(transport, result, packs, { start, perWeek });
    console.log(`Rows created: ${created}. Scheduled: ${scheduled}.`);
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
