// Phase 2 contract (stub). The app's Notion transport. The token lives in a
// file in the app data folder (like Linear's), read only by Rust; the
// webview never sees it after it is saved.

import type { NotionTransport } from "./api";

export type NotionStatus = { connected: boolean };

/** invoke("notion_request", {method, path, body}). Rust adds the token and Notion-Version. */
export const tauriNotionTransport: NotionTransport = async request => {
  throw new Error(`not built: tauriNotionTransport ${request.path}`);
};

export async function notionStatus(): Promise<NotionStatus>
{
  throw new Error("not built: notionStatus");
}

/** Checks the token with GET /v1/users/me before saving it. */
export async function notionSetToken(token: string): Promise<NotionStatus>
{
  throw new Error(`not built: notionSetToken ${token.length}`);
}

export async function notionClearToken(): Promise<NotionStatus>
{
  throw new Error("not built: notionClearToken");
}
