const CLICKABLE = "button, [role=button], a, label";

function trimmedIncludes(el: Element, text: string): boolean {
  return (el.textContent ?? "").trim().includes(text);
}

export function isVisible(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.hidden) return false;
  if (el.closest("[hidden], [aria-hidden='true']")) return false;
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function findSmallestByText(
  text: string,
  root: ParentNode = document,
): Element | null {
  const nodes = root.querySelectorAll("*");
  let best = null as Element | null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const el of nodes) {
    if (!isVisible(el) || !trimmedIncludes(el, text)) continue;
    const content = (el.textContent ?? "").trim();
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

export function findBySelector(selector: string): Element | null {
  const el = document.querySelector(selector);
  if (!el || !isVisible(el)) return null;
  return el;
}

export function resolveStepTarget(
  options: { text?: string; selector?: string },
  root?: ParentNode,
): Element | null {
  if (options.selector) {
    return findBySelector(options.selector);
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

export function pressKey(el: Element | null, key: string): void {
  const target =
    el instanceof HTMLElement ? el : (document.activeElement ?? document.body);
  const init = { key, bubbles: true, cancelable: true };
  target.dispatchEvent(new KeyboardEvent("keydown", init));
  target.dispatchEvent(new KeyboardEvent("keypress", init));
  target.dispatchEvent(new KeyboardEvent("keyup", init));
}

export function textPresent(text: string, root?: ParentNode): boolean {
  return findSmallestByText(text, root) !== null;
}
