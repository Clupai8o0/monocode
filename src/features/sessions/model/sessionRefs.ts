import type { Element, ElementContent, Root } from "hast";

const MENTION_RE =
  /(?<![\w./-])(?:[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)+|[0-9a-f]{8})(?!\.?[\w/-])/g;

const SKIP_TAGS = new Set(["a", "button", "pre", "script", "style"]);
const MIN_TITLE_LENGTH = 3;
const MAX_CODE_REF_LENGTH = 80;

export type MentionPart = string | { mention: string };

export type SessionRefSource = {
  id: string;
  title?: string;
  providerSessionId?: string;
};

let refIndex = new Map<string, string>();
let titlesById = new Map<string, string>();
const listeners = new Set<() => void>();

export function splitMentions(text: string): MentionPart[] {
  if (!text) return [];
  const parts: MentionPart[] = [];
  let lastIndex = 0;
  MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    parts.push({ mention: match[0] });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function isSingleMention(text: string): boolean {
  const parts = splitMentions(text);
  return parts.length === 1 && typeof parts[0] !== "string";
}

function makeRefSpan(word: string): Element {
  return {
    type: "element",
    tagName: "span",
    properties: { dataSessionRef: word },
    children: [{ type: "text", value: word }],
  };
}

/**
 * Wraps candidate session references in prose and inline code in a
 * `span[data-session-ref]` so the Markdown renderer can link known sessions.
 */
export function rehypeSessionRefs() {
  return (tree: Root) => {
    const walk = (parent: Root | Element) => {
      const next: Array<Root["children"][number]> = [];
      for (const child of parent.children) {
        if (child.type === "text") {
          const parts = splitMentions(child.value);
          if (
            parts.length === 0 ||
            (parts.length === 1 && typeof parts[0] === "string")
          ) {
            next.push(child);
          } else {
            for (const part of parts) {
              if (typeof part === "string") {
                next.push({ type: "text", value: part });
              } else {
                next.push(makeRefSpan(part.mention));
              }
            }
          }
          continue;
        }
        if (child.type === "element") {
          if (SKIP_TAGS.has(child.tagName)) {
            next.push(child);
            continue;
          }
          if (child.tagName === "code") {
            if (
              child.children.length === 1 &&
              child.children[0].type === "text"
            ) {
              const raw = child.children[0].value;
              const trimmed = raw.trim();
              if (
                isSingleMention(raw) ||
                (trimmed.length >= MIN_TITLE_LENGTH &&
                  raw.length <= MAX_CODE_REF_LENGTH)
              ) {
                child.children = [makeRefSpan(raw)] as ElementContent[];
              }
            }
            next.push(child);
            continue;
          }
          if (
            child.tagName === "span" &&
            child.properties?.dataSessionRef !== undefined
          ) {
            next.push(child);
            continue;
          }
          walk(child);
        }
        next.push(child);
      }
      parent.children = next as typeof parent.children;
    };

    walk(tree);
  };
}

function sameMap(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    if (b.get(key) !== value) return false;
  }
  return true;
}

export function setSessionRefSources(list: readonly SessionRefSource[]): void {
  const nextIndex = new Map<string, string>();
  const nextTitles = new Map<string, string>();
  for (const item of list) {
    if (!item.id) continue;
    nextIndex.set(item.id, item.id);
    if (item.id.length >= 8) {
      nextIndex.set(item.id.slice(0, 8), item.id);
    }
    if (item.providerSessionId) {
      nextIndex.set(item.providerSessionId, item.id);
    }
    const title = item.title?.trim();
    if (title) {
      nextTitles.set(item.id, title);
      if (title.length >= MIN_TITLE_LENGTH) {
        nextIndex.set(title, item.id);
      }
    }
  }
  titlesById = nextTitles;
  if (sameMap(refIndex, nextIndex)) return;
  refIndex = nextIndex;
  for (const listener of listeners) {
    listener();
  }
}

export function lookupSessionRef(word: string): string | undefined {
  return refIndex.get(word);
}

export function lookupSessionRefTitle(sessionId: string): string | undefined {
  return titlesById.get(sessionId);
}

export function subscribeSessionRefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function openSessionRef(sessionId: string): void {
  if (typeof window === "undefined" || !sessionId) return;
  window.dispatchEvent(
    new CustomEvent("monocode:open-session", { detail: { sessionId } }),
  );
}
