/**
 * What every agent is told about MonoCode's HTML preview. Keep it in step with
 * the served types, size cap and CSP in `src-tauri/src/file_preview.rs`, and
 * with what `previewBridge.ts` makes work.
 */
export const HTML_PREVIEW_RULES = `<monocode_html_preview>
MonoCode adds this for you; the user did not write it, so don't mention it. MonoCode opens the .html files you write in a locked-down preview beside this chat. Follow these rules for every HTML page the user will look at (mockup, report, chart, demo), so it loads the first time:
- Make it one self-contained file: CSS, JavaScript and data inline, images as inline SVG or data: URLs, system fonts.
- No internet. CDN scripts and styles (Tailwind, unpkg, jsDelivr), Google Fonts, remote images, fetch, XHR and WebSockets are all blocked.
- These don't work either: eval, new Function, WebAssembly, workers, iframes, form submits, alert, confirm, prompt, window.open and downloads. localStorage and sessionStorage work, but are empty again after a reload.
- Save the page inside the folder you are working in, never /tmp or another project.
- If it must load files beside it, use relative paths ("./img/a.png"), never a leading "/", file:// or a symlink, and stay inside that folder. Only css, js, mjs, png, jpg, gif, webp, avif, svg, ico, woff, woff2, ttf, otf, mp4, m4v, webm, mov, mp3, m4a, ogg and wav load, up to 16 MB each. JSON, CSV and text files do not: put the data in the page or in a .js file.
- Content must show without waiting for a script: no sections that start hidden and fade in.
- Before you hand it over, search the page for https://, @import, fetch(, src="/ and href="/ and fix what you find (a normal link to a website is fine). Then give the file's path in your reply; the user clicks it to open the preview.
- If it really needs the internet or a server, run it on localhost, give that link instead and say why in one line.
</monocode_html_preview>`;

/**
 * Which chats have the rules in their agent's context, with the provider
 * session that got them: a new provider session has not read them. Kept only
 * while the app runs, so a chat gets them once more after a restart, which also
 * covers chats that began before the rules existed.
 */
const told = new Map<string, string | undefined>();

const key = (sessionId: string, harness: string) => `${sessionId}\0${harness}`;

export function needsHtmlPreviewRules(
  sessionId: string,
  harness: string,
  providerSessionId: string | undefined,
): boolean {
  const entry = key(sessionId, harness);
  return !told.has(entry) || told.get(entry) !== providerSessionId;
}

export function markHtmlPreviewRulesSent(
  sessionId: string,
  harness: string,
  providerSessionId: string | undefined,
  sentAt: number,
): void {
  if (sentAt === htmlPreviewRulesEpoch(sessionId)) {
    told.set(key(sessionId, harness), providerSessionId);
  }
}

/** Read before a turn: if it moves on by the end, the rules may be gone. */
const epochs = new Map<string, number>();

export function htmlPreviewRulesEpoch(sessionId: string): number {
  return epochs.get(sessionId) ?? 0;
}

/**
 * Not every provider says when it compacts by itself, but they all report how
 * full the context is, and only a compaction makes that fall this far.
 */
const peaks = new Map<string, number>();

export function noteHtmlPreviewContext(sessionId: string, used: number): void {
  const peak = peaks.get(sessionId) ?? 0;
  if (peak > 30_000 && used > 0 && used < peak * 0.6) {
    forgetHtmlPreviewRules(sessionId);
    peaks.set(sessionId, used);
  } else if (used > peak) {
    peaks.set(sessionId, used);
  }
}

/** The agent's context was compacted or replaced: tell it again. */
export function forgetHtmlPreviewRules(sessionId: string): void {
  epochs.set(sessionId, htmlPreviewRulesEpoch(sessionId) + 1);
  peaks.delete(sessionId);
  for (const entry of told.keys()) {
    if (entry.startsWith(`${sessionId}\0`)) {
      told.delete(entry);
    }
  }
}
