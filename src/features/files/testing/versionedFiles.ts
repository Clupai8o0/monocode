import { createHash } from "node:crypto";

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");

const isMissing = (error: unknown) =>
  /No such file|ENOENT|os error 2/i.test(
    error instanceof Error ? error.message : String(error),
  );

/**
 * Tests only. Lets a fake `invoke` that knows `read_text_file` and
 * `write_text_file` also answer the editor's versioned commands the way the
 * Rust side does (SHA-256 versions, refused saves), by calling the fake's own
 * read and write. Calls still reach the fake under the old names, so tests can
 * keep asserting on them.
 */
export function withVersionedFiles(inner: Invoke): Invoke {
  return async (command, args) => {
    if (command === "read_text_file_versioned") {
      const content = (await inner("read_text_file", { path: args?.path })) as string;
      return {
        content,
        version: sha256(content),
        size: Buffer.byteLength(content, "utf8"),
      };
    }
    if (command === "write_text_file_checked") {
      const expected = args?.expectedVersion as string | null | undefined;
      if (expected != null) {
        let current: string | null;
        try {
          current = (await inner("read_text_file", { path: args?.path })) as string;
        } catch (error) {
          if (!isMissing(error)) throw error;
          current = null;
        }
        if (expected === "missing") {
          if (current !== null) throw "CONFLICT:changed";
        } else if (current === null) {
          throw "CONFLICT:deleted";
        } else if (sha256(current) !== expected) {
          throw "CONFLICT:changed";
        }
      }
      const content = args?.content as string;
      await inner("write_text_file", { path: args?.path, content });
      return { version: sha256(content) };
    }
    if (command === "editor_watch_set") return undefined;
    return inner(command, args);
  };
}
