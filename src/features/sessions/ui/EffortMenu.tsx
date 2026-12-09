import { Check } from "../../../shared/ui/icons";
import {
  useEffect,
  useId,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { isEffortSettingId, type ModelSetting } from "../model/models";
import { Popover } from "../../../shared/ui/Popover";
import type { PopoverSide } from "../../../shared/lib/popover";
import "./ModelPicker.css";

export const SETTING_MENU_WIDTH = 210;

const EFFORT_TILE_COLUMNS = 32;
const EFFORT_TILE_ROWS = 5;

export function isEffortSetting(setting: ModelSetting): boolean {
  return isEffortSettingId(setting.id);
}

export function settingLabel(setting: ModelSetting): string {
  return setting.id === "effort" || setting.id === "reasoning"
    ? "Effort"
    : setting.label;
}

export function effortTileTone(
  setting: ModelSetting,
  value: string,
): "ultra" | "max" | undefined {
  if (!isEffortSetting(setting)) return undefined;
  const normalized = value.toLowerCase();
  return normalized === "ultra"
    ? "ultra"
    : normalized === "max"
      ? "max"
      : undefined;
}

export function EffortTileShimmer() {
  return (
    <span className="codex-effort-tiles" aria-hidden="true">
      {Array.from(
        { length: EFFORT_TILE_COLUMNS * EFFORT_TILE_ROWS },
        (_, index) => {
          const column = index % EFFORT_TILE_COLUMNS;
          const row = Math.floor(index / EFFORT_TILE_COLUMNS);
          const centerColumn = (EFFORT_TILE_COLUMNS - 1) / 2;
          const centerRow = (EFFORT_TILE_ROWS - 1) / 2;
          const distance = Math.hypot(
            (column - centerColumn) / centerColumn,
            (row - centerRow) / centerRow,
          );
          const filled = (index * 73 + index * index * 19 + 23) % 101 < 65;
          return (
            <span
              key={index}
              className={`codex-effort-tile${filled ? " codex-effort-tile--filled" : ""}`}
              style={{ "--tile-distance": distance } as CSSProperties}
            />
          );
        },
      )}
    </span>
  );
}

export function EffortMenu({
  anchor,
  side = "top",
  setting,
  value,
  onPick,
  onDismiss,
}: {
  anchor: HTMLElement | null;
  side?: PopoverSide;
  setting: ModelSetting;
  value: string;
  onPick(value: string): void;
  onDismiss(): void;
}) {
  const menuId = useId();
  const [active, setActive] = useState(() => {
    const index = setting.options.findIndex((option) => option.value === value);
    return index >= 0 ? index : 0;
  });

  useEffect(() => {
    const index = setting.options.findIndex((option) => option.value === value);
    setActive(index >= 0 ? index : 0);
  }, [setting, value]);

  const pick = (nextValue: string) => {
    onPick(nextValue);
    onDismiss();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const count = setting.options.length;
    if (count === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setActive((index) => (index + direction + count) % count);
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    const option = setting.options[active];
    if (option) pick(option.value);
  };

  return (
    <Popover
      anchor={anchor}
      side={side}
      width={SETTING_MENU_WIDTH}
      autoFocus
      onDismiss={() => onDismiss()}
      role="menu"
      aria-label={settingLabel(setting)}
      aria-activedescendant={
        setting.options.length > 0 ? `${menuId}-${active}` : undefined
      }
      tabIndex={-1}
      onKeyDown={onKeyDown}
      data-effort-menu
      className="p-1 font-sans"
    >
      {setting.options.map((option, index) => {
        const selected = option.value === value;
        const highlighted = index === active;
        const tileTone = effortTileTone(setting, option.value);
        return (
          <button
            key={option.value}
            id={`${menuId}-${index}`}
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setActive(index)}
            onClick={() => pick(option.value)}
            className={`flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] ${
              highlighted
                ? "bg-selection text-content"
                : "text-content hover:bg-content/5"
            } ${tileTone ? "codex-effort-option" : ""}`}
            data-effort-tone={tileTone}
          >
            {tileTone ? <EffortTileShimmer /> : null}
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            {selected ? (
              <Check
                className="size-3.5 shrink-0 text-content/50"
                strokeWidth={2}
              />
            ) : null}
          </button>
        );
      })}
    </Popover>
  );
}
