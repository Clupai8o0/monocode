import type { Block } from "./session";

const EFFORT_LINE = /^effort\s*:\s*([\w-]+)\s+now\s*,\s*([\w-]+)\s+needed\b/i;

/** The line and nothing else, not even an answer on the same line. */
const BARE_LINE =
  /^effort\s*:\s*[\w-]+\s+now\s*,\s*[\w-]+\s+needed\s*(\([^)\n]*\))?\s*\.?$/i;

/**
 * The first non-empty line, with emphasis markers removed. Only the opening
 * line is scanned so long replies stay cheap to inspect.
 */
function firstContentLine(text: string): string {
  let start = 0;
  const length = text.length;
  while (start < length) {
    let end = text.indexOf("\n", start);
    if (end < 0) {
      end = length;
    }
    const line = text.slice(start, end).replace(/[*`_]/g, "").trim();
    if (line) {
      return line;
    }
    start = end + 1;
  }
  return "";
}

/** Reads <now> and <needed> from a reply's first non-empty line, ignoring markdown. */
export function parseEffortLine(
  text: string,
): { now: string; needed: string } | null {
  const first = firstContentLine(text);
  const match = first ? EFFORT_LINE.exec(first) : null;
  return match
    ? { now: match[1].toLowerCase(), needed: match[2].toLowerCase() }
    : null;
}

/** Reads <needed> from a reply's first non-empty line, ignoring markdown. */
export function parseEffortNeeded(text: string): string | null {
  return parseEffortLine(text)?.needed ?? null;
}

/** A plan-mode reply has been moved to a plan block by the time a turn ends. */
export function isEffortLineBlock(block: Pick<Block, "role" | "text">): boolean {
  return (
    (block.role === "assistant" || block.role === "plan") &&
    parseEffortLine(block.text) != null
  );
}

export function lastEffortLine(
  blocks: readonly Pick<Block, "role" | "text">[],
  start: number,
  end: number,
): number {
  for (let i = end - 1; i >= start; i--) {
    if (isEffortLineBlock(blocks[i])) {
      return i;
    }
  }
  return -1;
}

/**
 * The latest <needed> of a turn. The line comes before any tool call, so with
 * tools in the turn it is on an earlier assistant block, not the last one. A
 * plan-mode reply has already been moved to a plan block by the time a turn ends.
 */
export function effortNeededOfBlocks(
  blocks: readonly Pick<Block, "role" | "text">[],
): string | null {
  return effortNeededFrom(blocks, 0, blocks.length);
}

export function effortNeededFrom(
  blocks: readonly Pick<Block, "role" | "text">[],
  start: number,
  end: number,
): string | null {
  for (let i = end - 1; i >= start; i--) {
    const block = blocks[i];
    if (block.role !== "assistant" && block.role !== "plan") {
      continue;
    }
    const needed = parseEffortNeeded(block.text);
    if (needed) {
      return needed;
    }
  }
  return null;
}

function onlyEffortLines(text: string): boolean {
  let start = 0;
  let first: { now: string; needed: string } | null = null;
  const length = text.length;
  while (start < length) {
    let end = text.indexOf("\n", start);
    if (end < 0) {
      end = length;
    }
    const line = text.slice(start, end).replace(/[*`_]/g, "").trim();
    start = end + 1;
    if (!line) {
      continue;
    }
    const parsed = parseEffortLine(line);
    if (!first) {
      first = parsed;
      if (!first || !BARE_LINE.test(line)) {
        return false;
      }
      continue;
    }
    if (
      !BARE_LINE.test(line) ||
      parsed?.now !== first.now ||
      parsed.needed !== first.needed
    ) {
      return false;
    }
  }
  return first != null;
}

/**
 * True when a non-empty line follows the effort line and the block is not
 * only that line repeated. Stops at the first such line.
 */
function continuedPastEffortLine(text: string): boolean {
  let start = 0;
  let first: { now: string; needed: string } | null = null;
  let bare = true;
  let extra = false;
  const length = text.length;
  while (start < length) {
    let end = text.indexOf("\n", start);
    if (end < 0) {
      end = length;
    }
    const line = text.slice(start, end).replace(/[*`_]/g, "").trim();
    start = end + 1;
    if (!line) {
      continue;
    }
    if (!first) {
      first = parseEffortLine(line);
      if (!first) {
        return false;
      }
      if (!BARE_LINE.test(line)) {
        bare = false;
      }
      continue;
    }
    extra = true;
    const parsed = parseEffortLine(line);
    if (
      !BARE_LINE.test(line) ||
      parsed?.now !== first.now ||
      parsed.needed !== first.needed
    ) {
      return true;
    }
  }
  return extra && !bare;
}

/**
 * On a raise the effort gate tells the model to end its reply on the line, so
 * MonoCode can raise the effort and send the turn on at once. True only when
 * it did: no work before the line's block, nothing after it but reasoning (an
 * interrupt note counts as something), and no text after the line itself: a
 * short finished answer ("No findings.") must not be run again.
 */
export function stoppedAtEffortLine(
  blocks: readonly Pick<Block, "role" | "text">[],
): boolean {
  return stoppedAtRange(blocks, 0, blocks.length);
}

export function stoppedAtRange(
  blocks: readonly Pick<Block, "role" | "text">[],
  start: number,
  end: number,
): boolean {
  const line = lastEffortLine(blocks, start, end);
  if (line < 0) {
    return false;
  }
  for (let i = line + 1; i < end; i++) {
    if (blocks[i].role !== "reasoning") {
      return false;
    }
  }
  // Status notes may come first; work (tools, text) may not.
  const needed = parseEffortNeeded(blocks[line].text);
  for (let i = start; i < line; i++) {
    const block = blocks[i];
    if (
      block.role !== "reasoning" &&
      block.role !== "system" &&
      !(
        isEffortLineBlock(block) &&
        onlyEffortLines(block.text) &&
        parseEffortNeeded(block.text) === needed
      )
    ) {
      return false;
    }
  }
  return onlyEffortLines(blocks[line].text);
}

/**
 * True when the model went on after its line: more text below it, or any
 * work (text, tools) in a later block. The gate tells it to end on the line
 * when it asks for more, but it does not always listen.
 */
export function workedPastEffortLine(
  blocks: readonly Pick<Block, "role" | "text">[],
): boolean {
  return workedPastRange(blocks, 0, blocks.length);
}

export function workedPastRange(
  blocks: readonly Pick<Block, "role" | "text">[],
  start: number,
  end: number,
): boolean {
  const line = lastEffortLine(blocks, start, end);
  if (line < 0) {
    return false;
  }
  if (continuedPastEffortLine(blocks[line].text)) {
    return true;
  }
  for (let i = line + 1; i < end; i++) {
    const role = blocks[i].role;
    if (role !== "reasoning" && role !== "system") {
      return true;
    }
  }
  return false;
}
