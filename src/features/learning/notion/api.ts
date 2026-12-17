// Phase 2 contract (stub). The Notion calls Learn makes, behind a transport so
// tests and the setup script never need the app. See
// docs/plans/2026-12-17-learn-phase-2.md, "Notion".
//
// This file and setup.ts must stay free of app imports (Tauri, React,
// localStorage): scripts/learn-notion-setup.ts runs them under vite-node.

/** Every request sends this Notion-Version header. */
export const NOTION_VERSION = "2026-03-11";

export type NotionRequest = {
  method: "GET" | "POST" | "PATCH";
  /** Starts with /v1/, e.g. "/v1/data_sources/<id>/query". */
  path: string;
  body?: unknown;
};

export type NotionResponse = { status: number; body: unknown };

export type NotionTransport = (request: NotionRequest) => Promise<NotionResponse>;

export class NotionError extends Error
{
  constructor(message: string, readonly status: number, readonly code: string)
  {
    super(message);
    this.name = "NotionError";
  }
}

/** Send one request; throw NotionError (with Notion's code and message) on status >= 400. */
export async function notionCall<T>(transport: NotionTransport, request: NotionRequest): Promise<T>
{
  throw new Error(`not built: notionCall ${typeof transport} ${request.path}`);
}

/** A database or page id from a Notion URL or a bare id, dashed 8-4-4-4-12 lower case. null when none. */
export function parseNotionId(input: string): string | null
{
  throw new Error(`not built: parseNotionId ${input}`);
}

/** A transport over fetch with a bearer token, for the setup script. Waits and retries a 429 up to 3 times. */
export function fetchTransport(token: string, fetcher: typeof fetch = fetch): NotionTransport
{
  throw new Error(`not built: fetchTransport ${token.length} ${typeof fetcher}`);
}
