import { invoke } from "@tauri-apps/api/core";
import type { ElsewhereList, ProjectRef, TranscriptPage } from "../model/types";

export function listElsewhere(
  projects: readonly ProjectRef[],
  only: readonly string[],
  ownIds: readonly string[],
) {
  return invoke<ElsewhereList>("elsewhere_list", { projects, only, ownIds });
}

export function readElsewhere(
  projects: readonly ProjectRef[],
  projectId: string,
  sessionId: string,
  before: number | undefined,
  limit: number,
  ownIds: readonly string[],
) {
  return invoke<TranscriptPage>("elsewhere_read", {
    projects,
    projectId,
    sessionId,
    before: before ?? null,
    limit,
    ownIds,
  });
}
