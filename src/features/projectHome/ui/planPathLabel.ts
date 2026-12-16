import {
  displayPath,
  isEqualOrInside,
  prettyCwd,
  slash,
} from "../../../shared/lib/paths";

/** Plan file path for display: project-relative, else home-short, else absolute. */
export function planPathLabel(path: string, project: string): string {
  const normalized = slash(path);
  const file = normalized.replace(/^\/private\//, "/");
  const root = slash(project).replace(/^\/private\//, "/");
  if (isEqualOrInside(file, root)) {
    return displayPath(file, root);
  }
  const pretty = prettyCwd(normalized);
  if (pretty === "~" || pretty.startsWith("~/")) {
    return pretty;
  }
  return normalized;
}
