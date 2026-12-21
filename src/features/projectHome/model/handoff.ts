import { useEffect, useState } from "react";
import { report } from "../../../platform/errors/report";
import {
  isMissingFileError,
  readTextFileVersioned,
  statFiles,
} from "../../../platform/tauri/fs";
import { splitMarkdownFrontmatter } from "../../../shared/lib/markdownFrontmatter";
import { watchFile } from "../../files/model/fileWatch";

export const HANDOFF_FILE = ".claude/handoff.md";

type HandoffSummary = { heading: string; lines: string[] };
type HandoffState =
  | { status: "loading" }
  | { status: "none" }
  | {
      status: "ready";
      path: string;
      summary: HandoffSummary;
      mtimeMs: number | null;
    };

function plainLine(line: string): string {
  const text = line
    .replace(/^(?:[-*]|\d+\.)\s+/, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .trim();
  return text.length > 220 ? `${text.slice(0, 219)}…` : text;
}

/** Handoffs put the newest entry first. Never fill a short entry from an older one. */
export function summarizeHandoff(text: string): HandoffSummary | null {
  const { body } = splitMarkdownFrontmatter(text);
  let fence = "";
  let heading = "";
  let inEntry = false;
  let sawTitle = false;
  let collecting = true;
  const lines: string[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const row = raw.trim();
    if (fence) {
      if (row.startsWith(fence) && /^(`+|~+)$/.test(row)) fence = "";
      continue;
    }
    fence = /^(`{3,}|~{3,})/.exec(row)?.[0] ?? "";
    if (fence || !row || /^#{3,6}\s|^(-{3,}|\*{3,}|_{3,})$/.test(row)) continue;
    if (/^#{1,2}\s/.test(row)) {
      if (inEntry) break;
      // A second top-level heading starts an older entry (handoffs that use
      // `#` per entry): keep the first one.
      if (!row.startsWith("##") && sawTitle) break;
      if (!row.startsWith("##")) sawTitle = true;
      // A title and preamble are fallbacks only until we find the first entry.
      inEntry = row.startsWith("##");
      collecting = inEntry || !heading;
      if (collecting) {
        heading = plainLine(row.replace(/^#+\s+/, ""));
        lines.length = 0;
      }
      continue;
    }
    if (!collecting || lines.length === 2) continue;
    const line = plainLine(row);
    if (line) lines.push(line);
    if (inEntry && lines.length === 2) break;
  }
  return heading || lines.length ? { heading, lines } : null;
}

async function loadHandoff(path: string): Promise<HandoffState> {
  try {
    const { content } = await readTextFileVersioned(path);
    const summary = summarizeHandoff(content);
    if (!summary) return { status: "none" };
    // A failed stat should only cost us the age, not the handoff itself.
    const [stat] = await statFiles([path]).catch(() => []);
    return { status: "ready", path, summary, mtimeMs: stat?.mtimeMs ?? null };
  } catch (error) {
    if (!isMissingFileError(error)) report(error, "projectHome.loadHandoff");
    return { status: "none" };
  }
}

export function useHandoff(project: string): HandoffState {
  const path = `${project.replace(/\/+$/, "")}/${HANDOFF_FILE}`;
  const [result, setResult] = useState<{ path: string; state: HandoffState }>();
  useEffect(() => {
    let generation = 0;
    const read = () => {
      const mine = ++generation;
      void loadHandoff(path).then((state) => {
        if (mine === generation) setResult({ path, state });
      });
    };
    read();
    const unwatch = watchFile(path, read);
    return () => {
      generation++;
      unwatch();
    };
  }, [path]);
  return result?.path === path ? result.state : { status: "loading" };
}
