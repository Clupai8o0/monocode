// The app's Notion transport. The token lives in a
// file in the app data folder (like Linear's), read only by Rust; the
// webview never sees it after it is saved.

import { invoke } from "@tauri-apps/api/core";
import type { NotionTransport } from "./api";

export type NotionStatus = { connected: boolean };

/** invoke("notion_request", {method, path, body}). Rust adds the token and Notion-Version. */
export const tauriNotionTransport: NotionTransport = async request => {
  return invoke("notion_request", { method: request.method, path: request.path, body: request.body ?? null });
};
tauriNotionTransport.searchOnly = true;

export async function notionStatus(): Promise<NotionStatus>
{
  return invoke("notion_status");
}

/** Checks the token with GET /v1/users/me before saving it. */
export async function notionSetToken(token: string): Promise<NotionStatus>
{
  return invoke("notion_set_token", { token });
}

export async function notionClearToken(): Promise<NotionStatus>
{
  return invoke("notion_clear_token");
}
