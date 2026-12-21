import { invoke } from "@tauri-apps/api/core";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";

const textKinds = new Map([
  ["csv", "Spreadsheet as text"],
  ["tsv", "Spreadsheet as text"],
  ["ipynb", "Notebook as JSON"],
  ["tex", "LaTeX source"],
]);

export const OPEN_IN_APP_BINARY: ReadonlySet<string> = new Set([
  "xlsx",
  "xls",
  "numbers",
  "docx",
  "pptx",
  "key",
  "pages",
]);

export const OPEN_IN_APP_EXTENSIONS: ReadonlySet<string> = new Set([
  ...textKinds.keys(),
  ...OPEN_IN_APP_BINARY,
]);

function localExtension(path: string): string {
  if (path.startsWith(REMOTE_PATH_PREFIX)) return "";
  const dot = path.lastIndexOf(".");
  return dot < 0 ? "" : path.slice(dot + 1).toLowerCase();
}

export function isOpenInAppPath(path: string): boolean {
  return OPEN_IN_APP_EXTENSIONS.has(localExtension(path));
}

export function isOpenInAppBinaryPath(path: string): boolean {
  return OPEN_IN_APP_BINARY.has(localExtension(path));
}

export function openInAppTextKind(path: string): string | undefined {
  return textKinds.get(localExtension(path));
}

// Share in-flight lookups too, including when multiple tabs are restored together.
const appNames = new Map<string, Promise<string | null>>();

export function defaultAppName(path: string): Promise<string | null> {
  const extension = localExtension(path);
  if (!OPEN_IN_APP_EXTENSIONS.has(extension)) return Promise.resolve(null);
  const cached = appNames.get(extension);
  if (cached) return cached;

  const lookup = invoke<string | null>("default_app_name", { path }).catch(
    () => {
      appNames.delete(extension);
      return null;
    },
  );
  appNames.set(extension, lookup);
  return lookup;
}

export function openInAppLabel(name: string | null): string {
  return name ? `Open in ${name}` : "Open in app";
}
