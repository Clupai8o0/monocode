import {
  memoryWithinBudget,
  readAgentFile,
  readMonoFileSnapshot,
  writeAgentFile,
  type AgentFilePath,
} from "../model/monoFiles";
import { archiveMemoryEntries, fitMemoryBudget, memoryDate } from "../model/monoMemory";
import type { Mono } from "../model/mono";

function append(text: string, section: string): string {
  return text ? `${text.trimEnd()}\n\n${section}` : section;
}

async function appendOnce(id: string, path: AgentFilePath, section: string) {
  const file = await readAgentFile(id, path);
  if (file.text?.includes(section)) return;
  await writeAgentFile(id, path, append(file.text ?? "", section), file.hash);
}

async function mergeMemory(id: string, heading: string, memory: string) {
  if (!memory.trim()) return;
  const file = await readAgentFile(id, "MEMORY.md");
  const before = file.text ?? "";
  const date = memoryDate();
  const section = `${heading}\n${memory.trimEnd()}`;
  if (before.includes(section)) return;

  const archive = await readAgentFile(id, "memory/archive.md");
  const history = archive.text ?? "";
  // A prior attempt may have saved both files before a later step failed.
  const archived = history.split("\n").map((line) => line.replace(/ · moved \d{4}-\d{2}-\d{2}$/, ""));
  const copied = new Set([...before.split("\n"), ...archived]);
  if (copied.has(heading) && memory.trimEnd().split("\n").every((line) => copied.has(line)))
    return;

  const fit = fitMemoryBudget(append(before, section), undefined, date);
  // Handwritten lines never move in fitMemoryBudget, even if they alone overflow.
  const budget = memoryWithinBudget(fit.text);
  if (budget.droppedLines) {
    fit.moved.push(...fit.text.trimEnd().split("\n").slice(-budget.droppedLines));
  }
  // Archive first. A conflict on the main file leaves the originals in place.
  if (fit.moved.length) {
    const previous = new Set(archived);
    const missing = fit.moved.filter((line) => !previous.has(line));
    if (missing.length) {
      const next = archiveMemoryEntries(history, missing, date);
      await writeAgentFile(id, "memory/archive.md", next, archive.hash);
    }
  }
  const next = budget.text ? budget.text + "\n" : "";
  if (next !== before) await writeAgentFile(id, "MEMORY.md", next, file.hash);
}

/** Leave the source files intact, including the full originals of archived notes. */
export async function mergeStarterMemory(
  id: string,
  source: Mono,
  name: string,
  stock: (text: string) => boolean,
) {
  const files = await readMonoFileSnapshot(source.id);
  const heading = `## From ${name}`;
  for (const topic of [...files.topics, "archive"]) {
    const path = `memory/${topic}.md` as const;
    const { text } = await readAgentFile(source.id, path);
    if (text?.trim()) await appendOnce(id, path, `${heading}\n${text}`);
  }
  for (const text of new Set([files.soul, source.instructions])) {
    if (text?.trim() && !stock(text)) {
      await appendOnce(id, "memory/Previous instructions.md", `${heading}\n${text}`);
    }
  }
  await mergeMemory(id, heading, files.memory);
}
