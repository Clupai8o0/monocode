import type { ChecklistOp } from "./types";

/** Keeps only the fields the fold reads, so a stored op stays small and safe. */
export function sanitizeChecklistOp(value: unknown): ChecklistOp | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const rec = value as Record<string, unknown>;
  if (typeof rec.action !== "string") return undefined;
  const op: ChecklistOp = { action: rec.action };
  if (typeof rec.title === "string") op.title = rec.title;
  if (Array.isArray(rec.items)) op.items = rec.items;
  if (Array.isArray(rec.numbers)) op.numbers = rec.numbers;
  if (typeof rec.number === "number") op.number = rec.number;
  return op;
}