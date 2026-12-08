import {
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Check, ChevronDown } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import type { HostAccount } from "../model/protocol";

const DEFAULT_LABEL = "Default login";

/** Which login on the host a new remote chat runs on. `undefined` is the
 * host's default login. */
export function RemoteAccountPicker({
  accounts,
  accountId,
  onSelect,
}: {
  /** The host's accounts for the chat's provider. */
  accounts: HostAccount[];
  accountId?: string;
  onSelect: (accountId: string | undefined) => void;
}) {
  const options: { id?: string; label: string }[] = [
    { label: DEFAULT_LABEL },
    ...accounts,
  ];
  const selected = Math.max(
    0,
    options.findIndex((option) => option.id === accountId),
  );
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const dismiss = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  };
  const pick = (option: { id?: string }) => {
    dismiss(true);
    onSelect(option.id);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setActive(
        (index) => (index + direction + options.length) % options.length,
      );
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActive(event.key === "Home" ? 0 : options.length - 1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const option = options[active];
      if (option) pick(option);
    } else if (event.key === "Escape") {
      event.preventDefault();
      dismiss(true);
    } else if (event.key === "Tab") {
      dismiss();
    }
  };
  const label = options[selected]?.label ?? DEFAULT_LABEL;

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={`Account: ${label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-remote-account-picker
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (open) dismiss(true);
          else {
            setActive(selected);
            setOpen(true);
          }
        }}
        className="flex h-6 min-w-0 items-center gap-1 rounded-md px-1.5 text-content/65 hover:bg-content/8 hover:text-content"
      >
        <span className="min-w-0 truncate">Account: {label}</span>
        <ChevronDown
          className={`size-3 shrink-0 text-content/50 ${open ? "rotate-180" : ""}`}
          strokeWidth={1.75}
        />
      </button>
      {open ? (
        <Popover
          anchor={button}
          side="bottom"
          align="start"
          width={220}
          maxHeight={260}
          autoFocus
          onDismiss={(reason) => dismiss(reason === "escape")}
          ignore="[data-remote-account-picker]"
          role="menu"
          aria-label="Choose the host account"
          aria-activedescendant={`${menuId}-${active}`}
          tabIndex={-1}
          onKeyDown={onKeyDown}
          className="overflow-y-auto p-1 font-sans text-content"
        >
          {options.map((option, index) => (
            <button
              key={option.id ?? ""}
              id={`${menuId}-${index}`}
              type="button"
              role="menuitemradio"
              aria-checked={index === selected}
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => pick(option)}
              className={`flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[12px] ${index === active ? "bg-content/8" : "hover:bg-content/8"}`}
            >
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {index === selected ? (
                <Check
                  className="size-3.5 shrink-0 text-content/55"
                  strokeWidth={2}
                />
              ) : null}
            </button>
          ))}
        </Popover>
      ) : null}
    </>
  );
}
