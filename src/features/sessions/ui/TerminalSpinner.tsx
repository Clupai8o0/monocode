import { useEffect, useState } from "react";
import { usePowerSaving } from "../../power/model/powerMode";

const FRAMES = [
  "⠋",
  "⠙",
  "⠹",
  "⠸",
  "⠼",
  "⠴",
  "⠦",
  "⠧",
  "⠇",
  "⠏",
] as const;

export function TerminalSpinner({
  className = "inline-block w-3.5 select-none text-center text-[11px] leading-none",
}: {
  className?: string;
}) {
  const [frame, setFrame] = useState(0);
  // Power saving holds one frame instead of redrawing 12 times a second.
  const saving = usePowerSaving();

  useEffect(() => {
    if (saving) return;
    const id = window.setInterval(
      () => setFrame((n) => (n + 1) % FRAMES.length),
      80,
    );
    return () => window.clearInterval(id);
  }, [saving]);

  return (
    <span aria-hidden className={className}>
      {FRAMES[frame]}
    </span>
  );
}
