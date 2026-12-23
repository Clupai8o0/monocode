import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GlassBackdrop } from "../../../app/shell/GlassBackdrop";
import { LAYER } from "../../../shared/lib/layers";
import {
  cachedNotificationPermission,
  openNotificationSettings,
  probeNotificationPermission,
  requestNotificationPermission,
} from "../../notifications/model/notifications";
import { snoozeIssues, useHealthIssues } from "../model/healthStore";
import { HealthActions, type HealthSection } from "./HealthActions";

function BannerPermission() {
  const [permission, setPermission] = useState(cachedNotificationPermission);
  const [requesting, setRequesting] = useState(false);
  useEffect(() => {
    const probe = () => void probeNotificationPermission().then(setPermission);
    probe();
    window.addEventListener("focus", probe);
    return () => window.removeEventListener("focus", probe);
  }, []);

  if (permission === "granted") return null;
  const turnOn = async () => {
    setRequesting(true);
    const next = await requestNotificationPermission();
    setPermission(next);
    if (next !== "granted") await openNotificationSettings().catch(() => {});
    setRequesting(false);
  };
  return (
    <p className="text-[12px] text-content/60">
      Banners are off, so this only shows here.{" "}
      <button
        type="button"
        disabled={requesting}
        onClick={turnOn}
        className="rounded font-medium text-content/80 hover:text-content hover:underline focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
      >
        Turn on
      </button>
    </p>
  );
}

export function AccountHealthNotice({
  bottomOffset = 42,
  onHeightChange,
  onOpenSettings,
}: {
  bottomOffset?: number;
  onHeightChange?: (height: number) => void;
  onOpenSettings: (section: HealthSection) => void;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const issues = useHealthIssues();
  const active = useMemo(() => issues.filter((row) => !row.muted && !row.snoozed), [issues]);
  // Keep the last content for the exit, without leaving its controls active.
  const [previous, setPrevious] = useState(active);
  const leaving = active.length === 0;
  const shown = leaving ? previous : active;
  const top = shown[0];
  const visible = !!top;
  useLayoutEffect(() => {
    if (!leaving || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setPrevious(active);
      return;
    }
    if (!visible) return;
    const timer = window.setTimeout(() => setPrevious(active), 160);
    return () => window.clearTimeout(timer);
  }, [active, leaving, visible]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || !onHeightChange) return;
    const measure = () => onHeightChange(panel.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => {
      observer.disconnect();
      onHeightChange(0);
    };
  }, [visible, onHeightChange]);

  if (!top) return null;
  const severity = top.severity === 2 ? "Needs fixing now" : "Needs attention soon";
  return createPortal(
    <section
      ref={panelRef}
      data-account-health-notice=""
      role="status"
      aria-label={`${severity}: ${top.title}`}
      inert={leaving}
      style={{ zIndex: LAYER.toast, bottom: bottomOffset }}
      className={`fixed right-3 isolate w-[min(340px,calc(100vw-24px))] overflow-hidden rounded-xl border border-content/10 text-content shadow-xl motion-safe:transition-[opacity,translate] motion-safe:duration-[160ms] motion-safe:ease-out ${leaving ? "motion-safe:translate-y-1 opacity-0" : "motion-safe:starting:translate-y-1 motion-safe:starting:opacity-0"}`}
    >
      <GlassBackdrop />
      <div
        className="relative z-[1] flex flex-col gap-2 overflow-y-auto overscroll-contain break-words p-3"
        style={{ maxHeight: `calc(100dvh - ${bottomOffset + 12}px)` }}
      >
        <div className="flex gap-2">
          {/* One title line tall, so the dot stays on the first line when the title wraps. */}
          <span className="flex h-[1lh] shrink-0 items-center text-[13px]">
            <span aria-hidden="true" className={`size-1.5 rounded-full ${top.severity === 2 ? "bg-red-400" : "bg-amber-400"}`} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div>
              <p data-health-issue={top.id} className="text-[13px] font-semibold text-balance">{top.title}</p>
              <p className="mt-1 text-[12px] leading-relaxed text-content/60">{top.detail}</p>
            </div>
            {shown.length > 1 && (
              <div className="space-y-1 text-[12px]">
                {shown.slice(1, 4).map(({ id, title }) => (
                  <p key={id} data-health-issue={id}>{title}</p>
                ))}
                {shown.length > 4 && <p className="text-content/60">and {shown.length - 4} more</p>}
              </div>
            )}
            <BannerPermission />
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <HealthActions
            issue={top}
            onOpenSettings={onOpenSettings}
            onLater={() => snoozeIssues(active.map(({ id }) => id), Date.now())}
          />
        </div>
      </div>
    </section>,
    document.body,
  );
}
