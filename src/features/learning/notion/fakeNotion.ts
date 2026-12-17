// Test double for Learn's Notion endpoints. Responses are copies, like HTTP JSON.
import type { NotionRequest, NotionResponse, NotionTransport } from "./api";

type Text = { text: { content: string }; plain_text?: string };
type Properties = Record<string, { title?: Text[]; rich_text?: Text[]; [type: string]: unknown }>;
type Schema = Record<string, { id: string; type: string }>;
type Database = {
  id: string;
  parent: { page_id: string };
  title: Text[];
  data_sources: { id: string; name: string }[];
  last_edited_time: string;
};
type Source = {
  id: string;
  parent: { type: string; database_id: string };
  database_parent: Database["parent"];
  properties: Schema;
  last_edited_time: string;
};
type Page = {
  id: string;
  parent: { data_source_id: string };
  properties: Properties;
  created_time: string;
  created_by: { id: string };
  last_edited_by: { id: string };
  last_edited_time: string;
};
type View = { id: string; database_id: string; name: string };

function richText(values: Text[]): Text[]
{
  return values.map(value => ({ ...value, plain_text: value.text?.content ?? value.plain_text }));
}

function pageValues(props: Properties): Properties
{
  return Object.fromEntries(Object.entries(props).map(([name, value]) => {
    const type = Object.keys(value)[0];
    if (value.title || value.rich_text) {
      return [name, { type, [type]: richText(value.title ?? value.rich_text ?? []) }];
    }
    return [name, { type, ...value }];
  }));
}

function schema(props: Properties): Schema
{
  return Object.fromEntries(Object.entries(props).map(([name, info]) => [
    name, { ...info, type: Object.keys(info)[0], id: info.title ? "title" : `prop-${name}` },
  ]));
}

function ok(body: unknown): NotionResponse
{
  return { status: 200, body: structuredClone(body) };
}

function failure(message: string, status = 400): NotionResponse
{
  return { status, body: { object: "error", code: status === 404 ? "object_not_found" : "validation_error", message } };
}

export class FakeNotion
{
  readonly calls: NotionRequest[] = [];
  readonly databases = new Map<string, Database>();
  readonly sources = new Map<string, Source>();
  readonly pages = new Map<string, Page>();
  readonly views: View[] = [];
  afterQuery?: () => void;
  /** Runs once after the next page GET, i.e. between a read and the write planned from it. */
  afterGet?: () => void;
  failViews = false;
  pageSize: number;
  private sequence = 0;
  private editedAt = 0;

  constructor({ pageSize = 100 } = {})
  {
    this.pageSize = pageSize;
  }

  private id(): string
  {
    return `00000000-0000-4000-8000-${String(++this.sequence).padStart(12, "0")}`;
  }

  private stamp(at?: number): string
  {
    const time = at ?? Math.max(Date.now(), this.editedAt + 1);
    this.editedAt = Math.max(this.editedAt, time);
    return new Date(time).toISOString();
  }

  editRow(pageId: string, props: Properties, at: number): void
  {
    const page = this.pages.get(pageId);
    if (!page) {
      throw new Error(`Unknown Notion page ${pageId}`);
    }
    Object.assign(page.properties, pageValues(props));
    page.last_edited_by = { id: "person" };
    page.last_edited_time = this.stamp(at);
  }

  private list(items: unknown[], cursor?: string | null): NotionResponse
  {
    const start = Number(cursor ?? 0);
    const end = start + this.pageSize;
    return ok({
      object: "list", results: items.slice(start, end), has_more: end < items.length,
      next_cursor: end < items.length ? String(end) : null,
    });
  }

  readonly transport: NotionTransport = async request => {
    this.calls.push(structuredClone(request));
    const { method, path } = request;
    const url = new URL(path, "https://api.notion.com");
    const cursor = url.searchParams.get("start_cursor");
    const body = structuredClone(request.body ?? {}) as {
      parent: { page_id: string; data_source_id: string };
      title: Text[]; initial_data_source: { properties: Properties }; properties: Properties;
      database_id: string; data_source_id: string; name: string; start_cursor?: string;
    };
    const [, , , id] = url.pathname.split("/");
    const route = `${method} ${url.pathname}`;
    if (route === "GET /v1/users/me") {
      return ok({ object: "user", id: "connection", type: "bot" });
    }
    if (route === `GET /v1/blocks/${id}/children`) {
      const children = [...this.databases.values()].filter(db => db.parent.page_id === id);
      return this.list(children.map(db => ({
        object: "block", id: db.id, type: "child_database", child_database: { title: db.title[0].plain_text },
      })), cursor);
    }
    if (route === "POST /v1/search") {
      return this.list([...this.sources.values()], body.start_cursor);
    }
    if (route === "POST /v1/databases") {
      if (!body.parent?.page_id || !body.initial_data_source?.properties) {
        return failure("Expected parent.page_id and initial_data_source.properties");
      }
      const databaseId = this.id();
      const sourceId = this.id();
      const db = {
        object: "database", id: databaseId, title: richText(body.title), parent: body.parent,
        data_sources: [{ id: sourceId, name: body.title[0].text.content }], last_edited_time: this.stamp(),
      };
      this.databases.set(db.id, db);
      this.sources.set(sourceId, {
        id: sourceId, parent: { type: "database_id", database_id: db.id }, database_parent: db.parent,
        properties: schema(body.initial_data_source.properties), last_edited_time: db.last_edited_time,
      });
      return ok(db);
    }
    if (route === `GET /v1/databases/${id}`) {
      return this.databases.has(id) ? ok(this.databases.get(id)) : failure("No database", 404);
    }
    if (route === `GET /v1/data_sources/${id}` || route === `PATCH /v1/data_sources/${id}`) {
      const source = this.sources.get(id);
      if (!source) {
        return failure("No data source", 404);
      }
      if (method === "PATCH") {
        Object.assign(source.properties, schema(body.properties));
        source.last_edited_time = this.stamp();
      }
      return ok(source);
    }
    if (route === "GET /v1/views") {
      // Like Notion, the list holds references only. The name needs GET /v1/views/{id}.
      const views = this.views.filter(view => view.database_id === url.searchParams.get("database_id"));
      return this.list(views.map(view => ({ object: "view", id: view.id })), cursor);
    }
    if (route === `GET /v1/views/${id}`) {
      const view = this.views.find(item => item.id === id);
      return view ? ok(view) : failure("No view", 404);
    }
    if (route === "POST /v1/views") {
      if (this.failViews || this.sources.get(body.data_source_id)?.parent.database_id !== body.database_id) {
        return failure("Notion refused this view.");
      }
      const view = { ...body, object: "view", id: this.id(), last_edited_time: this.stamp() };
      this.views.push(view);
      return ok(view);
    }
    if (route === `POST /v1/data_sources/${id}/query`) {
      if (!this.sources.has(id)) {
        return failure("No data source", 404);
      }
      const pages = [...this.pages.values()].filter(page => page.parent.data_source_id === id);
      const response = this.list(pages, body.start_cursor);
      const afterQuery = this.afterQuery;
      this.afterQuery = undefined;
      afterQuery?.();
      return response;
    }
    if (route === "POST /v1/pages") {
      if (!this.sources.has(body.parent?.data_source_id)) {
        return failure("No data source", 404);
      }
      const time = this.stamp();
      const page = {
        object: "page", id: this.id(), parent: body.parent,
        created_by: { id: "connection" }, last_edited_by: { id: "connection" },
        properties: pageValues(body.properties), created_time: time, last_edited_time: time,
      };
      this.pages.set(page.id, page);
      return ok(page);
    }
    if (route === `GET /v1/pages/${id}`) {
      const response = this.pages.has(id) ? ok(this.pages.get(id)) : failure("No page", 404);
      const afterGet = this.afterGet;
      this.afterGet = undefined;
      afterGet?.();
      return response;
    }
    if (route === `PATCH /v1/pages/${id}`) {
      const page = this.pages.get(id);
      if (!page) {
        return failure("No page", 404);
      }
      Object.assign(page.properties, pageValues(body.properties));
      page.last_edited_by = { id: "connection" };
      page.last_edited_time = this.stamp();
      return ok(page);
    }
    return failure(`Unknown Notion endpoint: ${method} ${path}`);
  };
}
