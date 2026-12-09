import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
} from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { parseAnsi, type AnsiRun } from "../model/ansi";
import {
  artifactLabel,
  type SessionStatus,
} from "../model/statusStrip";

export {
  useSessionStatus,
  type SessionStatus,
  type StatusSession,
} from "../model/statusStrip";

// Status lines use Nerd Font icons; the app's own mono font has none.
const NERD_FONTS =
  '"JetBrainsMono Nerd Font", "Symbols Nerd Font Mono", "Symbols Nerd Font", ui-monospace, monospace';

const CHIP =
  "flex items-center gap-1 whitespace-nowrap rounded-full bg-content/7 px-2 py-0.5 text-[10px] text-content/60 transition-colors hover:bg-content/12 hover:text-content/85";

function runStyle(run: AnsiRun): CSSProperties {
  const { color, background, bold, dim, italic } = run.style;
  return {
    ...(color ? { color } : {}),
    ...(background ? { background } : {}),
    ...(bold ? { fontWeight: 600 } : {}),
    ...(dim ? { opacity: 0.6 } : {}),
    ...(italic ? { fontStyle: "italic" } : {}),
  };
}

/** An older status script's ANSI line, drawn as the terminal would. */
export function StatusLine({
  line,
  ref,
}: {
  line: string;
  ref?: Ref<HTMLSpanElement>;
}) {
  const runs = useMemo(() => parseAnsi(line), [line]);
  return (
    <span
      ref={ref}
      className="min-w-0 truncate whitespace-pre"
      style={{ fontFamily: NERD_FONTS }}
    >
      {runs.map((run, i) => (
        <span key={i} style={runStyle(run)}>
          {run.text}
        </span>
      ))}
    </span>
  );
}

/** Compaction count beside the context meter: muted at 1, warning at 2, error at 3+. */
export function CompactionsLabel({ compactions }: { compactions: number }) {
  if (compactions <= 0) {
    return null;
  }
  const tone =
    compactions >= 3
      ? "text-red-500 dark:text-red-400"
      : compactions === 2
        ? "text-amber-500 dark:text-amber-400"
        : "text-content/45";
  return (
    <span
      data-compactions={compactions}
      className={`shrink-0 whitespace-nowrap font-mono text-[11px] leading-none tabular-nums ${tone}`}
      title="Times this conversation has been compacted. Past two, a /clear plus a handoff keeps more."
    >
      · {compactions} {compactions === 1 ? "compaction" : "compactions"}
    </span>
  );
}

/**
 * The session's artifact links in the composer's bottom row
 * (or an older script's whole ANSI line).
 */
export function StatusStrip({ status }: { status: SessionStatus }) {
  const { data, line, links } = status;

  // An older script's line has priority: when the chips would squeeze it, they
  // fold into one "N links" chip that opens a popover menu.
  const strip = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLSpanElement>(null);
  const fullChips = useRef<HTMLSpanElement>(null);
  const [folded, setFolded] = useState(false);

  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) {
      return;
    }
    const measure = () => {
      const chips = fullChips.current?.offsetWidth ?? 0;
      const text = details.current?.scrollWidth ?? 0;
      const room =
        el.clientWidth - parseFloat(getComputedStyle(el).columnGap || "0");
      setFolded(room > 0 && chips > 0 && text + chips > room);
    };
    measure();
    let live = true;
    // The font can land after the first measure and widen the text.
    void document.fonts?.ready.then(() => {
      if (live) {
        measure();
      }
    });
    if (typeof ResizeObserver === "undefined") {
      return () => {
        live = false;
      };
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [line, links]);

  // An older script sends an ANSI line instead of data; show it as it is.
  const legacy = !data && line;
  if (!legacy && links.length === 0) {
    return null;
  }
  return (
    <div
      ref={strip}
      data-status-strip=""
      className="relative flex min-w-0 flex-1 items-center justify-end gap-3 overflow-hidden pl-2 font-mono text-[11px] leading-4"
    >
      {legacy ? <StatusLine line={line} ref={details} /> : null}
      {links.length > 0 ? (
        <>
          {/* Off-screen non-interactive copy, measured to decide whether the chips fit. */}
          <span
            ref={fullChips}
            aria-hidden="true"
            className="pointer-events-none invisible absolute left-0 top-0 flex w-max items-center gap-1"
          >
            {links.map((url) => (
              <span key={url} className={CHIP}>
                <ExternalLink className="size-3" strokeWidth={2} />
                {artifactLabel(url)}
              </span>
            ))}
          </span>
          {folded ? (
            <LinksMenu links={links} />
          ) : (
            <span className="flex shrink-0 items-center gap-1">
              {links.map((url) => (
                <LinkChip key={url} url={url} />
              ))}
            </span>
          )}
        </>
      ) : null}
    </div>
  );
}

function openLink(url: string) {
  void openUrl(url).catch(() => {
    // Ignore opener failures outside Tauri or without a registered browser handler.
  });
}

function LinkChip({ url }: { url: string }) {
  return (
    <button
      type="button"
      data-artifact-link={url}
      title={url}
      onClick={() => openLink(url)}
      className={CHIP}
    >
      <ExternalLink className="size-3" strokeWidth={2} />
      {artifactLabel(url)}
    </button>
  );
}

function LinksMenu({ links }: { links: string[] }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title="Artifact links"
        onClick={() => setMenuOpen((value) => !value)}
        className={`shrink-0 ${CHIP}`}
      >
        <ExternalLink className="size-3" strokeWidth={2} />
        {links.length} {links.length === 1 ? "link" : "links"}
      </button>
      {menuOpen ? (
        <Popover
          anchor={trigger}
          side="top"
          align="end"
          autoFocus
          onDismiss={() => setMenuOpen(false)}
          role="menu"
          aria-label="Artifact links"
          className="min-w-[14rem] p-1"
        >
          {links.map((url) => (
            <button
              key={url}
              type="button"
              role="menuitem"
              data-artifact-link={url}
              title={url}
              className="flex h-7 w-full items-center gap-2 rounded-lg px-2 text-left font-mono text-[12px] leading-none text-content hover:bg-content/10"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setMenuOpen(false);
                openLink(url);
              }}
            >
              <ExternalLink className="size-3 shrink-0" strokeWidth={2} />
              <span className="min-w-0 flex-1 truncate">
                {artifactLabel(url)}
              </span>
            </button>
          ))}
        </Popover>
      ) : null}
    </>
  );
}
