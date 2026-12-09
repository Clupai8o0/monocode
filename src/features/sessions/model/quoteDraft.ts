export const ADD_TO_CHAT_EVENT = "monocode:add-to-chat";

export type AddToChatMode = "quote" | "plain" | "line" | "removeLine";

export type AddToChatRequest = {
  text: string;
  mode: AddToChatMode;
  sessionId?: string;
};

export type QuoteRequest = {
  id: number;
  text: string;
  mode?: AddToChatMode;
};

export function requestAddToChat(
  text: string,
  mode: AddToChatMode = "quote",
  sessionId?: string,
) {
  if (typeof window === "undefined") return;
  const value = text.replace(/\r\n?/g, "\n").trim();
  if (!value) return;
  window.dispatchEvent(
    new CustomEvent<AddToChatRequest>(ADD_TO_CHAT_EVENT, {
      detail: { text: value, mode, ...(sessionId ? { sessionId } : {}) },
    }),
  );
}

/** Initial composer text for an add-to-chat request that opens a new session. */
export function composerSeedForAddToChat(
  text: string,
  mode: AddToChatMode = "quote",
): string {
  if (mode === "plain") return appendComposerInsert("", text);
  if (mode === "line") return appendDraftLine("", text);
  if (mode === "removeLine") return "";
  return appendSelectionQuote("", text);
}

export type QuoteConsumption = {
  draft: string;
  consumedId: number | null;
  changed: boolean;
};

export function isMarkdownBlockquotePosition(
  text: string,
  position: number,
): boolean {
  const index = Math.max(0, Math.min(position, text.length));
  const lineStart = text.lastIndexOf("\n", Math.max(0, index - 1)) + 1;
  return /^ {0,3}>/.test(text.slice(lineStart, index));
}

export function appendSelectionQuote(draft: string, text: string): string {
  const selected = text.replace(/\r\n?/g, "\n").trim();
  if (!selected) return draft;

  const quote = selected
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
  return joinComposerInsert(draft, quote);
}

export function appendComposerInsert(draft: string, text: string): string {
  const selected = text.replace(/\r\n?/g, "\n").trim();
  if (!selected) return draft;
  return joinComposerInsert(draft, selected);
}

export function appendDraftLine(draft: string, text: string): string {
  const line = text.replace(/\r\n?/g, "\n").trim();
  if (!line) return draft;
  const existing = draft.replace(/\r\n?/g, "\n").split("\n");
  if (existing.some((entry) => entry.trim() === line)) return draft;
  if (!draft) return line;
  const separator = draft.endsWith("\n") ? "" : "\n";
  return `${draft}${separator}${line}`;
}

export function removeDraftLine(draft: string, text: string): string {
  const target = text.replace(/\r\n?/g, "\n").trim();
  if (!target || !draft) return draft;
  const lines = draft.replace(/\r\n?/g, "\n").split("\n");
  const idx = lines.findIndex((entry) => entry.trim() === target);
  if (idx === -1) return draft;
  lines.splice(idx, 1);

  // Collapse duplicate blank lines where the removed line sat.
  while (
    idx > 0 &&
    idx < lines.length &&
    lines[idx - 1].trim() === "" &&
    lines[idx].trim() === ""
  ) {
    lines.splice(idx, 1);
  }
  // Drop blank lines newly exposed at the start or end.
  if (idx === 0) {
    while (lines.length > 0 && lines[0].trim() === "") {
      lines.shift();
    }
  }
  if (idx >= lines.length) {
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
      lines.pop();
    }
  }
  return lines.join("\n");
}

export function consumeQuoteRequest(
  draft: string,
  consumedId: number | null,
  request: QuoteRequest | undefined,
): QuoteConsumption {
  if (!request || request.id === consumedId) {
    return { draft, consumedId, changed: false };
  }

  const next =
    request.mode === "plain"
      ? appendComposerInsert(draft, request.text)
      : request.mode === "line"
        ? appendDraftLine(draft, request.text)
        : request.mode === "removeLine"
          ? removeDraftLine(draft, request.text)
          : appendSelectionQuote(draft, request.text);
  return {
    draft: next,
    consumedId: request.id,
    changed: next !== draft,
  };
}

export function acknowledgeQuoteRequest(
  current: QuoteRequest | undefined,
  handledId: number,
): QuoteRequest | undefined {
  return current?.id === handledId ? undefined : current;
}

function joinComposerInsert(draft: string, block: string): string {
  const separator =
    draft.length === 0
      ? ""
      : draft.endsWith("\n\n")
        ? ""
        : draft.endsWith("\n")
          ? "\n"
          : "\n\n";
  return `${draft}${separator}${block}\n\n`;
}
