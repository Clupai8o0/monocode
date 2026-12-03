// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { clickTarget, findSmallestByText, textPresent, typeInto } from "./dom";

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("findSmallestByText", () => {
  it("picks the smallest visible matching element", () => {
    document.body.innerHTML = `
      <div id="root">
        <section>What should we work on?</section>
        <p><span>What should we work on?</span></p>
      </div>
    `;
    // happy-dom has no layout; give inline spans a smaller box than blocks.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const width = this.tagName === "SPAN" ? 120 : 600;
        return { width, height: 20 } as DOMRect;
      },
    );
    const target = findSmallestByText("What should we work on?");
    expect(target?.tagName).toBe("SPAN");
    expect(textPresent("What should we work on?")).toBe(true);
  });

  it("ignores text inside hidden descendants", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 100,
      height: 20,
    } as DOMRect);
    document.body.innerHTML = `<main><p>All good</p><span hidden>Error</span></main>`;
    expect(textPresent("All good")).toBe(true);
    expect(textPresent("Error")).toBe(false);
  });

  it("finds visible text inside a visibility-hidden parent", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 100,
      height: 20,
    } as DOMRect);
    document.body.innerHTML = `<div style="visibility:hidden">Gone<span style="visibility:visible">Shown</span></div>`;
    expect(textPresent("Shown")).toBe(true);
    expect(textPresent("Gone")).toBe(false);
  });

  it("clicks the closest button to matched text", () => {
    const click = vi.fn();
    document.body.innerHTML = `
      <button type="button"><span id="label">Send now</span></button>
    `;
    const label = document.getElementById("label")!;
    const button = label.closest("button")!;
    button.addEventListener("click", click);
    clickTarget(label);
    expect(click).toHaveBeenCalledTimes(1);
  });
});

describe("typeInto", () => {
  it("updates a React-style controlled textarea", () => {
    document.body.innerHTML = `<textarea id="composer"></textarea>`;
    const field = document.getElementById("composer") as HTMLTextAreaElement;
    const events: string[] = [];
    field.addEventListener("input", () => events.push("input"));
    typeInto(field, "hello");
    expect(field.value).toBe("hello");
    expect(document.activeElement).toBe(field);
    expect(events).toEqual(["input"]);
  });
});
