import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Copy, SmartPhone } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { setClaudeRemoteControl } from "../../../integrations/harness/providers/claude/claude";
import {
  setRemoteControlState,
  setRemoteControlWanted,
  useRemoteControl,
} from "../model/remoteControlStore";
import type { RemoteControlState } from "../model/types";

function textControlClass(open: boolean, extra = ""): string {
  return `flex h-6.5 min-w-0 items-center rounded-md px-1.5 text-[12px] transition-colors ${extra} ${
    open
      ? "bg-content/8 text-content"
      : "text-content/55 hover:bg-content/8 hover:text-content"
  }`;
}

export function RemoteControlButton({ sessionId }: { sessionId: string }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const state = useRemoteControl(sessionId);
  const on = state.status === "on";
  const showActive =
    state.status === "on" ||
    state.status === "waiting" ||
    state.status === "starting" ||
    state.status === "stopping";

  return (
    <>
      <button
        ref={anchor}
        type="button"
        data-remote-control
        className={textControlClass(open || showActive, "shrink-0 gap-1.5 whitespace-nowrap")}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Remote Control"
        title={buttonTitle(state)}
        onClick={() => setOpen(!open)}
      >
        <span className="relative">
          <SmartPhone className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
          {showActive ? (
            <span
              aria-hidden
              className={`absolute -right-0.5 -top-0.5 size-1.5 rounded-full ${dotClass(state)}`}
            />
          ) : null}
        </span>
        <span className="hidden @min-[420px]/composer-toolbar:inline">
          {on ? "Remote on" : "Remote"}
        </span>
      </button>
      {open ? (
        <Popover
          anchor={anchor}
          side="top"
          align="start"
          gap={6}
          width={300}
          ignore="[data-remote-control]"
          autoFocus
          aria-label="Remote Control"
          onDismiss={(reason) => {
            setOpen(false);
            if (reason === "escape") anchor.current?.focus();
          }}
        >
          <RemoteControlPanel sessionId={sessionId} state={state} />
        </Popover>
      ) : null}
    </>
  );
}

function turnOn(sessionId: string): void {
  setRemoteControlWanted(sessionId, true);
  if (!setClaudeRemoteControl(sessionId, true)) {
    setRemoteControlState(sessionId, { status: "waiting" });
  }
}

function turnOff(sessionId: string): void {
  setRemoteControlWanted(sessionId, false);
  if (!setClaudeRemoteControl(sessionId, false)) {
    setRemoteControlState(sessionId, { status: "off" });
  }
}

function buttonTitle(state: RemoteControlState): string {
  switch (state.status) {
    case "on":
      return "Remote Control is on: open this session on your phone";
    case "starting":
      return "Remote Control is starting";
    case "waiting":
      return "Remote Control starts with this session's next message";
    case "failed":
      return `Remote Control failed: ${state.error}`;
    default:
      return "Remote Control: drive this session from your phone";
  }
}

function dotClass(state: RemoteControlState): string {
  switch (state.status) {
    case "on":
      return "bg-emerald-500";
    case "failed":
      return "bg-amber-500";
    default:
      return "animate-pulse bg-accent";
  }
}

const ACTION =
  "rounded px-1.5 py-0.5 font-medium text-content/80 bg-content/6 hover:bg-content/10 hover:text-content disabled:opacity-40";

function RemoteControlPanel({
  sessionId,
  state,
}: {
  sessionId: string;
  state: RemoteControlState;
}) {
  const busy = state.status === "starting" || state.status === "stopping";
  const switchOn =
    state.status === "on" ||
    state.status === "waiting" ||
    state.status === "starting" ||
    state.status === "stopping";

  return (
    <div className="flex flex-col gap-2 p-3 text-[12px]">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[13px] font-semibold text-content">
          Remote Control
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={switchOn}
          aria-label="Remote Control"
          disabled={busy}
          className={`relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 ${
            switchOn ? "bg-accent" : "bg-content/20"
          }`}
          onClick={() => (switchOn ? turnOff(sessionId) : turnOn(sessionId))}
        >
          <span
            aria-hidden
            className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-[left] ${
              switchOn ? "left-[18px]" : "left-0.5"
            }`}
          />
        </button>
      </div>
      <span className="text-content/55">
        Drive this session from the Claude app on your phone, or claude.ai/code.
        It stays awake while MonoCode is open.
      </span>
      <StateLine state={state} />
      {state.status === "on" && state.url ? (
        <SessionLink url={state.url} />
      ) : null}
    </div>
  );
}

function StateLine({ state }: { state: RemoteControlState }) {
  switch (state.status) {
    case "waiting":
      return (
        <span className="text-content/70">
          Starts when this session&apos;s Claude starts. Send a message to start
          it now.
        </span>
      );
    case "starting":
      return <span className="text-content/70">Starting…</span>;
    case "stopping":
      return <span className="text-content/70">Turning off…</span>;
    case "failed":
      return <span className="text-amber-500">{state.error}</span>;
    case "on":
      if (state.error) {
        return (
          <span className="text-amber-500">Still on: {state.error}</span>
        );
      }
      return state.url ? null : (
        <span className="text-content/70">
          On. Find this session in the Claude app under Code.
        </span>
      );
    default:
      return null;
  }
}

function SessionLink({ url }: { url: string }) {
  const [image, setImage] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let disposed = false;
    void QRCode.toDataURL(url, {
      width: 360,
      margin: 1,
      errorCorrectionLevel: "L",
    })
      .then((value) => {
        if (!disposed) setImage(value);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [url]);
  return (
    <div className="flex flex-col items-center gap-2">
      {image ? (
        <img
          src={image}
          alt="QR code for this session's Remote Control link"
          className="size-40 rounded bg-white p-1"
        />
      ) : null}
      <span className="text-content/55">Scan with your phone&apos;s camera.</span>
      <div className="flex w-full items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-content/70" title={url}>
          {url}
        </span>
        <button
          type="button"
          className={`${ACTION} inline-flex items-center gap-1`}
          onClick={() => {
            void navigator.clipboard.writeText(url).then(() => setCopied(true));
          }}
        >
          <Copy className="size-3" strokeWidth={1.75} aria-hidden />
          {copied ? "Copied" : "Copy"}
        </button>
        <button
          type="button"
          data-remote-control-link
          className={ACTION}
          onClick={() => void openUrl(url)}
        >
          Open
        </button>
      </div>
    </div>
  );
}