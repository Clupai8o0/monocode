import { invoke } from "@tauri-apps/api/core";
import { zoneOffsets, type CostFamily } from "../model/costModel";

export type CostAccount = {
  key: string;
  harness: "claude" | "codex" | "opencode";
  label: string;
  dir: string;
};

export type CostRow = {
  date: string;
  account: string;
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

export function loadCostReport(): Promise<CostReport> {
  const days = 28;
  return invoke<CostReport>("cost_report", {
    days,
    offsets: zoneOffsets(Date.now(), days),
  });
}
