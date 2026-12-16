/**
 * In-memory composer drafts, keyed by session id.
 *
 * SessionPane keeps the text you are typing in a React ref so retyping while
 * the pane stays mounted does not re-render on every keystroke. A plain ref
 * only lives as long as that one component instance though: closing a
 * session's pane (or moving it to another split) unmounts SessionPane, and
 * the ref - and whatever you had typed - is gone with no warning the moment
 * it remounts.
 *
 * This module-level map survives that, because it lives outside the React
 * tree for as long as the app process is running: the draft comes back when
 * the pane for that session opens again.
 *
 * It does not survive an app restart or a full reload - that needs the
 * draft written into the session's persisted record on disk, which is a
 * separate, larger change (touches the Rust-side session_upsert schema
 * too).
 */
import type { McpTag } from "./mcpPicker";
import { appendDraftLine } from "./quoteDraft";

/** Only a task that inserted a line can remove it. Identical picks share it. */
export class ComposerDraft {
  text = "";
  private owners = new Map<string, Set<string>>();

  update(text: string) {
    if (this.text === text) return;
    this.text = text;
    if (!this.owners.size) return;
    const lines = new Set(text.split("\n"));
    for (const label of this.owners.keys()) {
      if (!lines.has(label)) this.owners.delete(label);
    }
  }

  pick(label: string, key: string, ticked: boolean) {
    const owners = this.owners.get(label);
    if (ticked) {
      if (owners) {
        owners.add(key);
        return;
      }
      if (appendDraftLine(this.text, label) === this.text) return;
      this.owners.set(label, new Set([key]));
      return "line";
    }
    if (!owners?.delete(key) || owners.size) return;
    this.owners.delete(label);
    return "removeLine";
  }
}

const drafts = new Map<string, ComposerDraft>();
const mcpTags = new Map<string, McpTag[]>();

export function composerDraft(sessionId: string): ComposerDraft {
  let draft = drafts.get(sessionId);
  if (!draft) {
    draft = new ComposerDraft();
    drafts.set(sessionId, draft);
  }
  return draft;
}

export function getComposerDraft(sessionId: string): string | undefined {
  return drafts.get(sessionId)?.text || undefined;
}

export function setComposerDraft(sessionId: string, text: string): void {
  if (text) {
    composerDraft(sessionId).update(text);
  } else {
    // An unchanged empty draft can still have a task awaiting insertion.
    if (drafts.get(sessionId)?.text) drafts.delete(sessionId);
    mcpTags.delete(sessionId);
  }
}

export function getComposerMcpTags(sessionId: string): McpTag[] {
  return mcpTags.get(sessionId) ?? [];
}

export function setComposerMcpTags(sessionId: string, tags: McpTag[]): void {
  if (tags.length > 0) {
    mcpTags.set(sessionId, tags);
  } else {
    mcpTags.delete(sessionId);
  }
}

export function clearComposerDraft(sessionId: string): void {
  drafts.delete(sessionId);
  mcpTags.delete(sessionId);
}
