// The Notion calls Learn makes, behind a transport so
// tests and the setup script never need the app. See
// docs/plans/2026-12-17-learn-phase-2.md, "Notion".
//
// This file and setup.ts must stay free of app imports (Tauri, React,
// localStorage): scripts/learn-notion-setup.ts runs them under vite-node.
//
// developers.notion.com/reference/ (2026-03-11): create-database, retrieve-database,
// retrieve-a-data-source, update-a-data-source, query-a-data-source, post-page,
// patch-page, page, get-block-children, post-search, list-views, create-view, get-self.
// See also /guides/data-apis/working-with-views for select grouping by property ID.

/** Every request sends this Notion-Version header. */
export const NOTION_VERSION = "2026-03-11";

export type NotionRequest = {
  method: "GET" | "POST" | "PATCH";
  /** Starts with /v1/, e.g. "/v1/data_sources/<id>/query". */
  path: string;
  body?: unknown;
};

export type NotionResponse = { status: number; body: unknown };

export type NotionTransport = ((request: NotionRequest) => Promise<NotionResponse>) & {
  /** Desktop's request allowlist excludes blocks. Use search for parent lookup there. */
  searchOnly?: boolean;
};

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
  const { status, body } = await transport(request);
  if (status >= 400) {
    const error = body as { message?: string; code?: string } | null;
    throw new NotionError(error?.message ?? `Notion returned HTTP ${status}.`, status, error?.code ?? "");
  }
  return body as T;
}

/** A database or page id from a Notion URL or a bare id, dashed 8-4-4-4-12 lower case. null when none. */
export function parseNotionId(input: string): string | null
{
  const value = input.trim();
  const bare = dashedId(value);
  if (bare) {
    return bare;
  }
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || !/(^|\.)notion\.(so|site)$/.test(url.hostname)) {
      return null;
    }
    const slug = url.pathname.replace(/\/+$/, "").split("/").pop() ?? "";
    const suffix = slug.match(/(?:^|-)([a-f0-9]{32}|[a-f0-9-]{36})$/i);
    return dashedId(url.searchParams.get("p") ?? "") ?? dashedId(suffix?.[1] ?? "");
  } catch {
    return null;
  }
}

function dashedId(value: string): string | null
{
  if (!/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(value)) {
    return null;
  }
  return value.replace(/-/g, "").toLowerCase().replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
}

export function wait(ms: number): Promise<void>
{
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** A transport over fetch with a bearer token, for the setup script. Waits and retries a 429 up to 3 times. */
export function fetchTransport(token: string, fetcher: typeof fetch = fetch, sleep = wait): NotionTransport
{
  return async ({ method, path, body }) => {
    const init: RequestInit = {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": NOTION_VERSION,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      redirect: "error",
    };
    for (let retry = 0; ; retry++) {
      const response = await fetcher(`https://api.notion.com${path}`, init);
      if (response.status !== 429 || retry === 3) {
        return { status: response.status, body: await response.json().catch(() => null) };
      }
      await response.body?.cancel();
      const seconds = Number(response.headers.get("Retry-After") ?? "1");
      await sleep(Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 1000);
    }
  };
}

type ListResponse<T> = { results: T[]; has_more: boolean; next_cursor: string | null };

/** A cursor belongs in the query string on GET, and in the JSON body on POST. */
export async function listAll<T>(
  transport: NotionTransport,
  path: string,
  body?: Record<string, unknown>,
): Promise<T[]>
{
  const items: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    const separator = path.includes("?") ? "&" : "?";
    const suffix = cursor ? `${separator}start_cursor=${encodeURIComponent(cursor)}` : "";
    const result: ListResponse<T> = await notionCall(transport, body
      ? { method: "POST", path, body: cursor ? { ...body, start_cursor: cursor } : body }
      : { method: "GET", path: path + suffix });
    items.push(...result.results);
    if (!result.has_more) {
      return items;
    }
    if (!result.next_cursor || result.next_cursor === cursor) {
      throw new Error("Notion did not return the next page.");
    }
    cursor = result.next_cursor;
  }
}
