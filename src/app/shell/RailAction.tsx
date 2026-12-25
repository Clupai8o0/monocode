import type { IconComponent } from "../../shared/ui/icons";
import { useRailTooltip } from "./RailTooltip";

type Props = {
  label: string;
  icon: IconComponent;
  onClick?: () => void;
  onOpenContextMenu?: (x: number, y: number) => void;
  active?: boolean;
  badge?: number;
  dot?: boolean;
  shortcut?: string;
  ariaLabel?: string;
};

export function RailIconRow({ items }: { items: Props[] }) {
  const { handlers, tooltip } = useRailTooltip("bottom");
  return (
    <div className="flex gap-1" {...handlers}>
      {items.map((item) => (
        <RailAction key={item.label} {...item} iconOnly />
      ))}
      {tooltip}
    </div>
  );
}

export function RailAction({
  label,
  icon: Icon,
  onClick,
  onOpenContextMenu,
  active = false,
  badge,
  dot = false,
  shortcut,
  ariaLabel,
  iconOnly = false,
}: Props & { iconOnly?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      onContextMenu={
        onOpenContextMenu
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.focus();
              onOpenContextMenu(event.clientX, event.clientY);
            }
          : undefined
      }
      onKeyDown={
        onOpenContextMenu
          ? (event) => {
              if (
                event.key !== "ContextMenu" &&
                !(event.shiftKey && event.key === "F10")
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.focus();
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenContextMenu(rect.left, rect.bottom);
            }
          : undefined
      }
      disabled={!onClick}
      aria-label={ariaLabel ?? label}
      aria-pressed={iconOnly ? active : undefined}
      data-rail-tip={iconOnly ? label : undefined}
      data-rail-tip-detail={iconOnly ? shortcut : undefined}
      className={`relative rounded-md ${
        iconOnly
          ? "grid size-7 shrink-0 place-items-center"
          : "flex w-full items-center gap-2 px-2 h-8 text-left"
      } ${
        active
          ? "bg-selection text-content"
          : "text-content/50 hover:bg-content/10 hover:text-content"
      } disabled:cursor-default disabled:opacity-40`}
    >
      <Icon
        className={`size-4 shrink-0 opacity-70${iconOnly && dot ? " compact-rail-icon-with-dot" : ""}`}
        strokeWidth={1.75}
      />
      {iconOnly ? null : (
        <span className="min-w-0 flex-1 truncate text-sm font-medium leading-tight">
          {label}
        </span>
      )}
      {badge != null ? (
        <span
          aria-hidden
          className={`grid shrink-0 place-items-center rounded-full bg-accent font-semibold leading-none text-white tabular-nums ${
            iconOnly
              ? "absolute -right-1 -top-1 h-3.5 min-w-3.5 px-0.5 text-[9px]"
              : "h-4 min-w-4 px-1.5 text-[10px]"
          }`}
        >
          {badge > 99 ? "99+" : badge}
        </span>
      ) : dot ? (
        <span
          aria-hidden
          className={`rounded-full bg-accent ${
            iconOnly ? "absolute right-1 top-1 size-1.5" : "size-2 shrink-0"
          }`}
        />
      ) : shortcut && !iconOnly ? (
        <span aria-hidden className="shrink-0 text-[11px] text-content/40">
          {shortcut}
        </span>
      ) : null}
    </button>
  );
}

export function RailSearch({
  label,
  icon: Icon,
  onClick,
  active = false,
  shortcut,
  ariaLabel,
}: {
  label: string;
  icon: IconComponent;
  onClick?: () => void;
  active?: boolean;
  shortcut?: string;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      aria-label={ariaLabel ?? label}
      className={`relative flex w-full min-w-0 items-center gap-2 rounded-md border border-content/8 px-1.5 shadow-sm h-8 text-left ${
        active
          ? "bg-selection text-content"
          : "text-content/50 hover:bg-content/10 hover:text-content"
      } disabled:cursor-default disabled:opacity-40`}
    >
      <Icon className="size-4 shrink-0 opacity-70" strokeWidth={1.75} />
      <span className="min-w-0 flex-1 truncate text-sm font-medium leading-tight">
        {label}
      </span>
      {shortcut ? (
        <span aria-hidden className="shrink-0 text-[11px] text-content/40">
          {shortcut}
        </span>
      ) : null}
    </button>
  );
}
