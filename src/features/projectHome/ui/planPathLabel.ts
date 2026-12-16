import {
  displayPath,
  isEqualOrInside,
  prettyCwd,
  slash,
} from "../../../shared/lib/paths";

/** Plan file path for display: project-relative, else home-short, else absolute. */
export function planPathLabel(path: string, project: string): string {
  const normalized = slash(path);
  if (isEqualOrInside(normalized, project)) {
    return displayPath(normalized, project);
  }
  const pretty = prettyCwd(normalized);
  if (pretty === "~" || pretty.startsWith("~/")) {
    return pretty;
  }
  return normalized;
}