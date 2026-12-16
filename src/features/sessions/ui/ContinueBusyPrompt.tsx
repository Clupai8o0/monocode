import { useEffect, useRef, type KeyboardEvent } from "react";

const BUTTON =
  "flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 hover:bg-content/10 hover:text-content";

const PRIMARY = `${BUTTON} bg-content/10 hover:bg-content/15`;

const QUIET = `${BUTTON} text-content/50`;

export function ContinueBusyPrompt({
  target,
  onWait,
  onStop,
  onCancel,
}: {
  target: string;
  onWait: () => void;
  onStop: () => void;
  onCancel: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const waitRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const id = setTimeout(() => {
      waitRef.current?.focus();
    }, 0);
    return () => {
      clearTimeout(id);
    };
  }, []);

  const buttons = () =>
    rootRef.current
      ? [...rootRef.current.querySelectorAll<HTMLButtonElement>("button")]
      : [];

  const focusAt = (index: number) => {
    const list = buttons();
    if (list.length === 0) {
      return;
    }
    const i = ((index % list.length) + list.length) % list.length;
    list[i]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { key } = event;
    if (key === "Tab") {
      return;
    }
    if (
      key === "ArrowRight" ||
      key === "ArrowLeft" ||
      key === "ArrowDown" ||
      key === "ArrowUp" ||
      key === "Enter" ||
      key === "Escape" ||
      key === " "
    ) {
      event.stopPropagation();
    }
    if (key === "Escape") {
      onCancel();
      return;
    }
    const list = buttons();
    if (list.length === 0) {
      return;
    }
    const current = list.indexOf(document.activeElement as HTMLButtonElement);
    if (key === "ArrowRight" || key === "ArrowDown") {
      focusAt(current < 0 ? 0 : current + 1);
    } else if (key === "ArrowLeft" || key === "ArrowUp") {
      focusAt(current < 0 ? list.length - 1 : current - 1);
    }
  };

  return (
    <div
      ref={rootRef}
      role="alertdialog"
      aria-label="Turn running"
      data-continue-busy
      className="flex flex-col gap-2 px-2 py-3 text-[12px] text-content/55"
      onKeyDown={onKeyDown}
    >
      <p className="text-content/85">A turn is running</p>
      <p className="text-pretty">
        Continue in {target} when it ends, or stop it now.
      </p>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <button ref={waitRef} type="button" className={PRIMARY} onClick={onWait}>
          Wait for it
        </button>
        <button type="button" className={BUTTON} onClick={onStop}>
          Stop and continue
        </button>
        <button type="button" className={QUIET} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}