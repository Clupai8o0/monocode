import type { Block } from "../../sessions/model/session";

export const MAX_PUBLISH_BODY = 8 * 1024 * 1024;
export const MAX_LOOKS = 200;
export const MAX_SEEN = 1000;
export const MAX_ICON_BYTES = 65_536;
export const ICON_BUDGET = 256 * 1024;
export const RECENT_BLOCKS = 60;

// Questions live on session.pendingQuestion. Approvals live in the transcript.
export function pendingApproval(block: Block): boolean {
  return Number.isSafeInteger(block?.approval?.requestId) && !block.approval?.decided;
}
