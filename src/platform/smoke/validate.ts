import type {
  HealthCheckStep,
  MeasureActionStep,
  PasteStep,
  ScreenTarget,
  SmokeScript,
  SmokeStep,
  WriteFileStep,
} from "./types";

const STEP_KINDS = new Set<SmokeStep["do"]>([
  "healthCheck",
  "waitFor",
  "expect",
  "expectNot",
  "click",
  "type",
  "paste",
  "press",
  "lowPower",
  "windowHide",
  "windowShow",
  "file",
  "git",
  "write",
  "snapshot",
  "wait",
  "scroll",
  "mark",
  "rss",
  "measure",
  "lag",
  "activity",
  "quit",
  "reload",
]);

const MEASURE_ACTION_KINDS = new Set<MeasureActionStep["do"]>([
  "healthCheck",
  "click",
  "type",
  "paste",
  "press",
  "lowPower",
  "windowHide",
  "windowShow",
  "write",
]);

const FORBIDDEN_MEASURE_ACTIONS = new Set([
  "measure",
  "lag",
  "activity",
  "quit",
  "reload",
  "wait",
  "snapshot",
  "mark",
  "rss",
  "waitFor",
  "expect",
  "expectNot",
  "file",
  "git",
]);

const DEFAULT_SCRIPT_TIMEOUT_MS = 120_000;
const DEFAULT_STEP_TIMEOUT_MS = 5_000;

function requireString(value: unknown, label: string, index: number): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`step ${index}: ${label} must be a non-empty string`);
  }
  return value;
}

function optionalString(
  value: unknown,
  label: string,
  index: number,
): string | undefined {
  return value === undefined ? undefined : requireString(value, label, index);
}

function optionalBoolean(
  value: unknown,
  label: string,
  index: number,
): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new Error(`step ${index}: ${label} must be a boolean`);
  }
  return value;
}

function parseScreenTarget(
  record: Record<string, unknown>,
  index: number,
): ScreenTarget {
  if (record.message !== undefined) {
    if (
      record.text !== undefined ||
      record.selector !== undefined ||
      record.in !== undefined
    ) {
      throw new Error(
        `step ${index}: message cannot be combined with text, selector, or in`,
      );
    }
    return { message: requireString(record.message, "message", index) };
  }
  if (record.selector !== undefined) {
    if (record.text !== undefined || record.in !== undefined) {
      throw new Error(`step ${index}: use text (with optional in) or selector`);
    }
    const selector = requireString(record.selector, "selector", index);
    const value = optionalString(record.value, "value", index);
    return value === undefined ? { selector } : { selector, value };
  }
  if (record.value !== undefined) {
    throw new Error(`step ${index}: value needs a selector`);
  }
  const text = requireString(record.text, "text", index);
  const within = optionalString(record.in, "in", index);
  return within ? { text, in: within } : { text };
}

function optionalTimeout(value: unknown, index: number): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`step ${index}: timeout must be a non-negative number`);
  }
  return value;
}

function parseClickStep(
  record: Record<string, unknown>,
  index: number,
  label: string,
): { do: "click"; text?: string; selector?: string; nth?: number } {
  const text =
    record.text === undefined
      ? undefined
      : requireString(record.text, "text", index);
  const selector =
    record.selector === undefined
      ? undefined
      : requireString(record.selector, "selector", index);
  if (!text && !selector) {
    throw new Error(`step ${index}: ${label} needs text or selector`);
  }
  if (text && selector) {
    throw new Error(
      `step ${index}: ${label} accepts text or selector, not both`,
    );
  }
  // `nth` picks the nth visible match of `selector` (0-based).
  const nth = record.nth;
  if (
    nth !== undefined &&
    (typeof nth !== "number" || !Number.isInteger(nth) || nth < 0 || !selector)
  ) {
    throw new Error(`step ${index}: nth needs a selector and a whole number >= 0`);
  }
  if (text) return { do: "click", text };
  return nth === undefined
    ? { do: "click", selector: selector! }
    : { do: "click", selector: selector!, nth };
}

function parseHealthCheck(record: Record<string, unknown>, index: number): HealthCheckStep {
  const { harness, signInEndsAt } = record;
  if (harness !== "claude" && harness !== "codex") {
    throw new Error(`step ${index}: healthCheck needs a Claude or Codex account`);
  }
  if (signInEndsAt !== undefined && signInEndsAt !== "+2h") {
    throw new Error(`step ${index}: healthCheck signInEndsAt must be +2h`);
  }
  return {
    do: "healthCheck", harness, signInEndsAt,
    accountId: requireString(record.accountId, "accountId", index),
    signedOut: optionalBoolean(record.signedOut, "signedOut", index),
  };
}

function parseLowPowerStep(
  record: Record<string, unknown>,
  index: number,
): { do: "lowPower"; on: boolean } {
  if (typeof record.on !== "boolean") {
    throw new Error(`step ${index}: lowPower needs on: true or false`);
  }
  return { do: "lowPower", on: record.on };
}

function parseWriteStep(
  record: Record<string, unknown>,
  index: number,
): WriteFileStep {
  const remove = optionalBoolean(record.delete, "delete", index);
  const text =
    record.text === undefined
      ? undefined
      : typeof record.text === "string"
        ? record.text
        : fail(index, "text must be a string");
  if (!remove && text === undefined) {
    return fail(index, "write needs text or delete: true");
  }
  if (remove && text !== undefined) {
    return fail(index, "write cannot have both text and delete");
  }
  if (
    record.repeat !== undefined &&
    (typeof record.repeat !== "number" ||
      !Number.isInteger(record.repeat) ||
      record.repeat < 1)
  ) {
    return fail(index, "repeat must be a positive whole number");
  }
  return {
    do: "write",
    path: requireString(record.path, "path", index),
    text,
    repeat: record.repeat as number | undefined,
    delete: remove,
    timeout: optionalTimeout(record.timeout, index),
  };
}

function parsePasteStep(
  record: Record<string, unknown>,
  index: number,
): PasteStep {
  if (typeof record.text !== "string") {
    return fail(index, "text must be a string");
  }
  if (
    record.repeat !== undefined &&
    (typeof record.repeat !== "number" ||
      !Number.isInteger(record.repeat) ||
      record.repeat < 0)
  ) {
    return fail(index, "repeat must be a non-negative whole number");
  }
  return {
    do: "paste",
    text: record.text,
    repeat: record.repeat as number | undefined,
    selector: optionalString(record.selector, "selector", index),
  };
}

function parseMeasureAction(raw: unknown, index: number): MeasureActionStep {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`step ${index}: measure action must be an object`);
  }
  const record = raw as Record<string, unknown>;
  const kind = record.do;
  if (typeof kind !== "string") {
    throw new Error(`step ${index}: measure action missing do`);
  }
  if (FORBIDDEN_MEASURE_ACTIONS.has(kind)) {
    throw new Error(`step ${index}: measure action cannot be ${kind}`);
  }
  if (!MEASURE_ACTION_KINDS.has(kind as MeasureActionStep["do"])) {
    throw new Error(`step ${index}: measure action must be one of ${[...MEASURE_ACTION_KINDS].join(", ")}`);
  }

  switch (kind) {
    case "click":
      return parseClickStep(record, index, "measure action click");
    case "paste":
      return parsePasteStep(record, index);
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
    case "healthCheck":
      return parseHealthCheck(record, index);
    case "lowPower":
      return parseLowPowerStep(record, index);
    case "windowHide":
    case "windowShow":
      return { do: kind };
    case "write":
      return parseWriteStep(record, index);
    default:
      return fail(index, "unsupported measure action");
  }
}

function fail(index: number, message: string): never {
  throw new Error(`step ${index}: ${message}`);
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
        ...parseScreenTarget(record, index),
        timeout: optionalTimeout(record.timeout, index),
      };
    case "click":
      return parseClickStep(record, index, "click");
    case "paste":
      return parsePasteStep(record, index);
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
    case "healthCheck":
      return parseHealthCheck(record, index);
    case "lowPower":
      return parseLowPowerStep(record, index);
    case "windowHide":
    case "windowShow":
      return { do: kind };
    case "write":
      return parseWriteStep(record, index);
    case "file": {
      const missing = optionalBoolean(record.missing, "missing", index);
      const equals =
        record.equals === undefined
          ? undefined
          : typeof record.equals === "string"
            ? record.equals
            : fail(index, "equals must be a string");
      if (!missing && equals === undefined) {
        return fail(index, "file needs equals or missing: true");
      }
      if (missing && equals !== undefined) {
        return fail(index, "file cannot have both equals and missing");
      }
      return {
        do: "file",
        path: requireString(record.path, "path", index),
        equals,
        missing,
        timeout: optionalTimeout(record.timeout, index),
      };
    }
    case "git": {
      if (
        !Array.isArray(record.args) ||
        record.args.length === 0 ||
        !record.args.every((arg) => typeof arg === "string")
      ) {
        return fail(index, "args must be a non-empty array of strings");
      }
      const expect = optionalString(record.expect, "expect", index);
      const expectNot = optionalString(record.expectNot, "expectNot", index);
      if (expect === undefined && expectNot === undefined) {
        return fail(index, "git needs expect or expectNot");
      }
      return {
        do: "git",
        args: record.args as string[],
        cwd: optionalString(record.cwd, "cwd", index),
        expect,
        expectNot,
        timeout: optionalTimeout(record.timeout, index),
      };
    }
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
    case "scroll": {
      const to = record.to;
      if (to !== "top" && to !== "bottom") {
        return fail(index, "to must be top or bottom");
      }
      return {
        do: "scroll",
        selector: requireString(record.selector, "selector", index),
        to,
      };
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
    case "measure":
      return {
        do: "measure",
        name: requireString(record.name, "name", index),
        ...parseScreenTarget(record, index),
        action: parseMeasureAction(record.action, index),
        gone: optionalBoolean(record.gone, "gone", index),
        timeout: optionalTimeout(record.timeout, index),
      };
    case "activity":
      if (
        typeof record.ms !== "number" ||
        !Number.isFinite(record.ms) ||
        record.ms <= 0
      ) {
        throw new Error(`step ${index}: ms must be a positive number`);
      }
      return {
        do: "activity",
        name: requireString(record.name, "name", index),
        ms: record.ms,
      };
    case "lag": {
      if (
        typeof record.ms !== "number" ||
        !Number.isFinite(record.ms) ||
        record.ms < 0
      ) {
        throw new Error(`step ${index}: ms must be a non-negative number`);
      }
      return {
        do: "lag",
        name: requireString(record.name, "name", index),
        ms: record.ms,
      };
    }
    case "quit":
      if (record.save !== undefined && typeof record.save !== "boolean") {
        throw new Error(`step ${index}: save must be a boolean`);
      }
      return record.save ? { do: "quit", save: true } : { do: "quit" };
    case "reload":
      return { do: "reload" };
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
