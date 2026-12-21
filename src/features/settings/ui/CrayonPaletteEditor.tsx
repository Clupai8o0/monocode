import { useRef, useState, type JSX, type KeyboardEvent } from "react";
import { ColorPickerPopover } from "../../../shared/ui/ColorPickerPopover";
import { Popover } from "../../../shared/ui/Popover";
import {
  CRAYON_AREAS,
  CRAYON_AREA_LABELS,
  CRAYON_PRESETS,
  matchingCrayonPreset,
  shuffleCrayonPalette,
  type CrayonArea,
  type CrayonPalette,
} from "../model/crayonTheme";

const FILLS = CRAYON_AREAS.filter((area) => area !== "accent");

// The shared picker accepts only complete hex values. Select the next digit
// before typing so each keystroke leaves a valid colour for the live preview.
function prepareHexDigit(event: KeyboardEvent<HTMLDivElement>) {
  const input = event.target;
  if (
    !(input instanceof HTMLInputElement) ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey
  ) {
    return;
  }
  if (event.key === "#") {
    event.preventDefault();
    input.select();
    return;
  }
  if (!/^[0-9a-f]$/i.test(event.key)) return;
  const start = Math.max(1, input.selectionStart ?? 1);
  input.setSelectionRange(start, start + 1);
}

export function CrayonPaletteEditor({
  palette,
  onChange,
}: {
  palette: CrayonPalette;
  onChange: (next: CrayonPalette) => void;
}): JSX.Element {
  const [open, setOpen] = useState<CrayonArea | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const radios = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = matchingCrayonPreset(palette);

  function movePreset(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const { key } = event;
    const previous = key === "ArrowLeft" || key === "ArrowUp";
    if (!previous && key !== "ArrowRight" && key !== "ArrowDown") return;
    event.preventDefault();
    const count = CRAYON_PRESETS.length;
    const next = radios.current[(index + (previous ? -1 : 1) + count) % count];
    next?.focus();
    next?.click();
  }

  return (
    <div className="flex w-84 max-w-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="radiogroup"
          aria-label="Crayon palette"
          className="flex flex-1 flex-wrap gap-1.5"
        >
          {CRAYON_PRESETS.map((preset, index) => (
            <button
              key={preset.id}
              ref={(button) => {
                radios.current[index] = button;
              }}
              type="button"
              role="radio"
              aria-label={preset.label}
              title={preset.label}
              aria-checked={selected === preset.id}
              tabIndex={
                preset.id === (selected ?? CRAYON_PRESETS[0].id) ? 0 : -1
              }
              className="relative flex h-5 max-w-11 min-w-8 flex-1 overflow-hidden rounded-md hover:ring-1 hover:ring-content/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-content aria-checked:ring-2 aria-checked:ring-content"
              onKeyDown={(event) => movePreset(event, index)}
              onClick={() => {
                setOpen(null);
                onChange({ ...preset.palette });
              }}
            >
              {FILLS.map((area) => (
                <span
                  key={area}
                  className="flex-1"
                  style={{ backgroundColor: preset.palette[area] }}
                />
              ))}
              <span
                className="absolute top-1/2 left-1/2 size-2 -translate-1/2 rounded-full ring-1 ring-content/50"
                style={{ backgroundColor: preset.palette.accent }}
              />
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-label="Shuffle colors"
          className="rounded-md border border-content/10 px-2 py-1 text-[12px] text-content/70 hover:bg-content/10 hover:text-content"
          onClick={() => {
            setOpen(null);
            onChange(shuffleCrayonPalette());
          }}
        >
          Shuffle
        </button>
      </div>
      <div className="flex flex-wrap justify-between gap-x-1 gap-y-2">
        {CRAYON_AREAS.map((area) => (
          <button
            key={area}
            type="button"
            aria-label={`${CRAYON_AREA_LABELS[area]} color, ${palette[area]}`}
            aria-haspopup="dialog"
            aria-expanded={open === area}
            className="group flex flex-col items-center gap-1 rounded-md text-[10px] text-content/60 hover:text-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-content"
            onClick={(event) => {
              anchor.current = event.currentTarget;
              setOpen(open === area ? null : area);
              if (open !== area && event.detail === 0) {
                // Keyboard activation needs focus after the portal is placed.
                requestAnimationFrame(() => {
                  const input = picker.current?.querySelector("input");
                  input?.focus();
                  input?.select();
                });
              }
            }}
          >
            <span
              className="size-7 rounded-md border border-content/20 group-hover:border-content/50 group-aria-expanded:ring-2 group-aria-expanded:ring-content"
              style={{ backgroundColor: palette[area] }}
            />
            {CRAYON_AREA_LABELS[area]}
          </button>
        ))}
      </div>
      {open && (
        <Popover
          key={open}
          ref={picker}
          anchor={anchor}
          side="bottom"
          align="end"
          width={248}
          role="dialog"
          aria-label={`${CRAYON_AREA_LABELS[open]} color`}
          onDismiss={(reason) => {
            setOpen(null);
            if (reason === "escape") anchor.current?.focus();
          }}
          onKeyDown={(event) => {
            if (event.key === "Tab") {
              // Continue from the well, since the portal sits at the end of the page.
              setOpen(null);
              anchor.current?.focus();
              return;
            }
            prepareHexDigit(event);
          }}
          onInput={(event) => {
            const input = event.target;
            if (
              !(input instanceof HTMLInputElement) ||
              !/[A-F]/.test(input.value)
            )
              return;
            // React's lower-case rewrite otherwise moves the caret to the end.
            const caret = input.selectionStart;
            queueMicrotask(() => input.setSelectionRange(caret, caret));
          }}
          className="overflow-y-auto px-2 pb-2"
        >
          <ColorPickerPopover
            value={palette[open]}
            onChange={(hex) => onChange({ ...palette, [open]: hex })}
          />
        </Popover>
      )}
    </div>
  );
}
