import type { SmokeScript, SmokeStep } from "./types";

const STEP_KINDS = new Set<SmokeStep["do"]>([
  "waitFor",
  "expect",
  "expectNot",
  "click",
  "type",
  "press",
  "snapshot",
  "wait",
  "mark",
  "rss",
  "quit",
]);

const DEFAULT_SCRIPT_TIMEOUT_MS = 120_000;
const DEFAULT_STEP_TIMEOUT_MS = 5_000;

function requireString(value: unknown, label: string, index: number): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`step ${index}: ${label} must be a non-empty string`);
  }
  return value;
}

function optionalTimeout(value: unknown, index: number): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`step ${index}: timeout must be a non-negative number`);
  }
  return value;
}

function parseStep(raw: unknown, index: number): SmokeStep {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`step ${index}: must be an object`);
  }
  const record = raw as Record<string, unknown>;
  const kind = record.do;
  if (typeof kind !== "string" || !STEP_KINDS.has(kind as SmokeStep["do"])) {
    throw new Error(`step ${index}: unknown or missing do: ${String(kind)}`);
  }

  switch (kind) {
    case "waitFor":
    case "expect":
    case "expectNot":
      return {
        do: kind,
        text: requireString(record.text, "text", index),
        timeout: optionalTimeout(record.timeout, index),
      };
    case "click": {
      const text =
        record.text === undefined
          ? undefined
          : requireString(record.text, "text", index);
      const selector =
        record.selector === undefined
          ? undefined
          : requireString(record.selector, "selector", index);
      if (!text && !selector) {
        throw new Error(`step ${index}: click needs text or selector`);
      }
      if (text && selector) {
        throw new Error(
          `step ${index}: click accepts text or selector, not both`,
        );
      }
      return text
        ? { do: "click", text }
        : { do: "click", selector: selector! };
    }
    case "type":
      return {
        do: "type",
        text: requireString(record.text, "text", index),
        selector:
          record.selector === undefined
            ? undefined
            : requireString(record.selector, "selector", index),
      };
    case "press":
      return {
        do: "press",
        key: requireString(record.key, "key", index),
        selector:
          record.selector === undefined
            ? undefined
            : requireString(record.selector, "selector", index),
      };
    case "snapshot":
      return {
        do: "snapshot",
        name: requireString(record.name, "name", index),
      };
    case "wait": {
      if (
        typeof record.ms !== "number" ||
        !Number.isFinite(record.ms) ||
        record.ms < 0
      ) {
        throw new Error(`step ${index}: ms must be a non-negative number`);
      }
      return { do: "wait", ms: record.ms };
    }
    case "mark":
      return {
        do: "mark",
        name: requireString(record.name, "name", index),
      };
    case "rss":
      return {
        do: "rss",
        name: requireString(record.name, "name", index),
      };
    case "quit":
      return { do: "quit" };
    default:
      throw new Error(`step ${index}: unsupported step`);
  }
}

export function parseSmokeScript(raw: unknown): SmokeScript {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("script must be an object");
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.name !== "string" || record.name.length === 0) {
    throw new Error("script name must be a non-empty string");
  }
  const name = record.name;

  let timeoutMs = DEFAULT_SCRIPT_TIMEOUT_MS;
  if (record.timeoutMs !== undefined) {
    if (
      typeof record.timeoutMs !== "number" ||
      !Number.isFinite(record.timeoutMs) ||
      record.timeoutMs <= 0
    ) {
      throw new Error("timeoutMs must be a positive number");
    }
    timeoutMs = record.timeoutMs;
  }

  if (!Array.isArray(record.steps) || record.steps.length === 0) {
    throw new Error("script steps must be a non-empty array");
  }

  let seed: SmokeScript["seed"];
  if (record.seed !== undefined) {
    if (
      !record.seed ||
      typeof record.seed !== "object" ||
      Array.isArray(record.seed)
    ) {
      throw new Error("seed must be an object");
    }
    const seedRecord = record.seed as Record<string, unknown>;
    if (seedRecord.localStorage !== undefined) {
      if (
        !seedRecord.localStorage ||
        typeof seedRecord.localStorage !== "object" ||
        Array.isArray(seedRecord.localStorage)
      ) {
        throw new Error("seed.localStorage must be an object");
      }
      const localStorage: Record<string, string> = {};
      for (const [key, value] of Object.entries(seedRecord.localStorage)) {
        if (typeof value !== "string") {
          throw new Error(`seed.localStorage.${key} must be a string`);
        }
        localStorage[key] = value;
      }
      seed = { localStorage };
    } else {
      seed = {};
    }
  }

  const steps = record.steps.map((step, index) => parseStep(step, index));

  return { name, timeoutMs, seed, steps };
}

export function stepTimeout(step: SmokeStep): number {
  if ("timeout" in step && step.timeout !== undefined) {
    return step.timeout;
  }
  return DEFAULT_STEP_TIMEOUT_MS;
}
