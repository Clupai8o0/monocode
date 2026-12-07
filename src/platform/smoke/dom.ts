const CLICKABLE = "button, [role=button], a, label";

/** Hidden for its whole subtree: nothing inside can be on screen. */
function hidesSubtree(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  // Not visibility: a child can set visibility: visible and still show.
  return el.hidden || getComputedStyle(el).display === "none";
}

/**
 * Text each element shows on screen: hidden descendants contribute nothing,
 * so a hidden error message never satisfies `expect` or fails `expectNot`.
 * Zero-size wrappers still pass their children's text through.
 */
function visibleTexts(root: ParentNode): Map<Element, string> {
  const texts = new Map<Element, string>();
  const walk = (el: Element): string => {
    if (hidesSubtree(el)) return "";
    // visibility is inherited, so each element's computed value covers its
    // own text nodes; children are judged on their own.
    const ownTextShows = getComputedStyle(el).visibility !== "hidden";
    let text = "";
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (ownTextShows) text += child.nodeValue ?? "";
      } else if (child instanceof Element) {
        text += walk(child);
      }
    }
    texts.set(el, text);
    return text;
  };
  // A scoping element counts too, so `in` works on a leaf that holds the text.
  if (root instanceof Element) {
    walk(root);
  } else {
    for (const child of root.children) {
      walk(child);
    }
  }
  return texts;
}

export function isVisible(el: Element): boolean {
  if (!(el instanceof HTMLElement || el instanceof SVGElement)) return false;
  if (el.closest("[hidden]")) return false;
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function findSmallestByText(
  text: string,
  root: ParentNode = document,
): Element | null {
  let best = null as Element | null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const [el, shown] of visibleTexts(root)) {
    const content = shown.trim();
    if (!content.includes(text) || !isVisible(el)) continue;
    const rect = el.getBoundingClientRect();
    const area = Math.max(1, rect.width * rect.height);
    const score = content.length * 1_000_000 + area;
    // On a tie, the inner element wins.
    if (score < bestScore || (score === bestScore && best?.contains(el))) {
      best = el;
      bestScore = score;
    }
  }

  return best;
}

export function findBySelector(selector: string, nth = 0): Element | null {
  let seen = 0;
  for (const el of document.querySelectorAll(selector)) {
    if (!isVisible(el)) continue;
    if (seen === nth) return el;
    seen += 1;
  }
  return null;
}

export function resolveStepTarget(
  options: { text?: string; selector?: string; nth?: number },
  root?: ParentNode,
): Element | null {
  if (options.selector) {
    return findBySelector(options.selector, options.nth ?? 0);
  }
  if (options.text) {
    return findSmallestByText(options.text, root);
  }
  return null;
}

export function clickTarget(el: Element): void {
  const closest = el instanceof HTMLElement ? el.closest(CLICKABLE) : null;
  const target = (closest ?? el) as HTMLElement;
  target.click();
}

function setNativeValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  text: string,
) {
  const prototype =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (!setter) {
    throw new Error("input value setter unavailable");
  }
  setter.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

export function typeInto(el: Element, text: string): void {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    // Focus first so a later selectorless `press` reaches this field.
    el.focus();
    setNativeValue(el, text);
    return;
  }
  if (el instanceof HTMLElement && el.isContentEditable) {
    el.focus();
    document.execCommand("insertText", false, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }
  throw new Error("type target must be input, textarea, or contenteditable");
}

const MODIFIERS = {
  Meta: "metaKey",
  Control: "ctrlKey",
  Alt: "altKey",
  Shift: "shiftKey",
} as const;

const CHORD = /^((?:(?:Meta|Control|Alt|Shift)\+)*)(.+)$/;

/** "Meta+Shift+t" → key "t" with those modifiers held; "+" stays a key. */
export function parseKeyChord(chord: string): KeyboardEventInit {
  const [, held = "", key = chord] = CHORD.exec(chord) ?? [];
  const init: KeyboardEventInit = { key, bubbles: true, cancelable: true };
  for (const name of held.split("+").filter(Boolean)) {
    init[MODIFIERS[name as keyof typeof MODIFIERS]] = true;
  }
  return init;
}

export function pressKey(el: Element | null, key: string): void {
  const target =
    el instanceof HTMLElement ? el : (document.activeElement ?? document.body);
  const init = parseKeyChord(key);
  target.dispatchEvent(new KeyboardEvent("keydown", init));
  target.dispatchEvent(new KeyboardEvent("keypress", init));
  target.dispatchEvent(new KeyboardEvent("keyup", init));
}

export function textPresent(text: string, root?: ParentNode): boolean {
  return findSmallestByText(text, root) !== null;
}

/** `textPresent`, limited to elements matching `within` when it is given. */
export function textShown(text: string, within?: string): boolean {
  if (!within) return textPresent(text);
  for (const root of document.querySelectorAll(within)) {
    if (textPresent(text, root)) return true;
  }
  return false;
}
