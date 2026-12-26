import { invoke } from "@tauri-apps/api/core";
import { zoneOffsets, type CostFamily } from "../model/costModel";

export type CostAccount = {
  key: string;
  harness: "claude" | "codex" | "opencode" | "grok" | "antigravity";
  label: string;
  dir: string;
};

export type CostRow = {
  date: string;
  account: string;
  /** The repo or folder the calls ran in. Null for temporary and home folders. */
  project: string | null;
  harness: CostAccount["harness"];
  model: string;
  family: CostFamily;
  usd: number | null;
  savedUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  calls: number;
};

export type CostReport = {
  rows: CostRow[];
  accounts: CostAccount[];
  unpriced: string[];
  unreadable: number;
  scan: {
    ms: number;
    filesTotal: number;
    filesRead: number;
    bytesRead: number;
    cached: boolean;
  };
};

export async function loadCostReport(): Promise<CostReport> {
  const days = 28;
  const report = await invoke<CostReport>("cost_report", {
    days,
    offsets: zoneOffsets(Date.now(), days),
  });
  // An older build without the command, or a test double, answers something else.
  if (
    !report ||
    !Array.isArray(report.rows) ||
    !Array.isArray(report.accounts)
  ) {
    throw new Error("Cost report is not available");
  }
  return report;
}
