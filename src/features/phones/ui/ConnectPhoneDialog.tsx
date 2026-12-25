import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { Check, Clock, Copy, RefreshCw } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { remoteRequest } from "../../connections/model/connections";
import type { HostPhoneCode, HostPhoneRight, HostPhones, HostPhoneUse } from "../../connections/model/protocol";
import { inTurn, showsCode } from "../model/codeTurns";

const iconButton =
  "grid size-7 place-items-center rounded-md text-content/45 hover:bg-content/8 hover:text-content disabled:opacity-40";
const button =
  "rounded-lg bg-selection px-3 py-2 text-[13px] font-medium hover:bg-selection-hover disabled:opacity-40";

const RIGHTS: HostPhoneRight[] = ["chat", "files", "edit", "full"];
/** Full control is a choice the person makes, never the start. */
const USUAL: HostPhoneRight[] = ["chat", "files", "edit"];
const CHOICES: { right: HostPhoneRight; label: string }[] = [
  { right: "chat", label: "Send messages and answer approvals" },
  { right: "files", label: "Open files" },
  { right: "edit", label: "Change files and delete chats" },
  { right: "full", label: "Full control: add projects and use the terminal" },
];

function errorText(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason);
}

function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function withRight(current: HostPhoneRight[], right: HostPhoneRight, on: boolean) {
  const next = new Set(current);
  if (on) {
    next.add(right);
    if (right === "edit") next.add("files");
    if (right === "full") return RIGHTS;
  } else {
    next.delete(right);
    // Full control is all of them, and changing files starts with opening them.
    next.delete("full");
    if (right === "files") next.delete("edit");
  }
  return RIGHTS.filter(item => next.has(item));
}

/** `deadline` is on this computer's clock; the engine's may differ. */
type Code = HostPhoneCode & { deadline: number };

/** Waits between tries to stop a code, in ms. Together longer than a code lasts. */
const RETRIES = [1_000, 4_000, 15_000, 40_000, 60_000, 60_000, 60_000, 60_000, 60_000];

/** Stops a code from working. Answers the phone that already used it, null if
 * none did, and undefined if the code could not be stopped. */
function cancel(machineId: string, secret: string) {
  return remoteRequest<HostPhoneUse>(machineId, "phones.cancel", { secret }).catch(reason => {
    console.warn("[phones] Could not cancel the code", reason);
    return undefined;
  });
}

export function ConnectPhoneDialog({
  machineId,
  computerName,
  serverState,
  serverError,
  others,
  onClose,
  onConnected,
}: {
  machineId: string;
  computerName: string;
  serverState?: HostPhones["state"];
  serverError?: string;
  /** The person's other computers connect to the phone too. */
  others?: boolean;
  onClose: () => void;
  onConnected: () => void;
}) {
  const [rights, setRights] = useState<HostPhoneRight[]>(USUAL);
  const [code, setCode] = useState<Code | null>(null);
  const [image, setImage] = useState("");
  const [paired, setPaired] = useState<HostPhoneUse>(null);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The code that was asked about once more after its time ran out. */
  const [checked, setChecked] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const ticket = useRef(0);
  const mounted = useRef(true);
  const joined = useRef(false);
  const connected = useRef(onConnected);
  connected.current = onConnected;
  /** The code a phone could still use. */
  const live = useRef<string | null>(null);
  const retrying = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const allowKey = rights.join("\0");

  const found = (use: NonNullable<HostPhoneUse>) => {
    joined.current = true;
    if (mounted.current) setPaired(use);
    connected.current();
  };

  // The dialog can be gone by the time the answer comes.
  const drop = (secret: string) =>
    cancel(machineId, secret).then(use => {
      // A code that could not be stopped is still live, so it is tried again.
      if (use !== undefined && live.current === secret) live.current = null;
      // Without a name it is a phone that has already left again.
      if (use?.name) found(use);
      return use;
    });

  useEffect(() => {
    mounted.current = true;
    heading.current?.focus();
    const closed = showsCode(machineId);
    return () => {
      mounted.current = false;
      closed();
      // Read in turn: a request still under way may bring a newer code.
      void inTurn(machineId, async () => {
        if (live.current && await drop(live.current) === undefined) void retry(live.current);
      });
    };
  }, []);

  // Out of turn: any newer code stops this one too, so it need not wait.
  const retry = async (secret: string) => {
    if (retrying.current === secret) return;
    retrying.current = secret;
    for (const wait of RETRIES) {
      await new Promise(resolve => setTimeout(resolve, wait));
      // It can also have been stopped or found used in the meantime.
      if (live.current !== secret || await drop(secret) !== undefined) return;
    }
  };

  const ask = (allow: HostPhoneRight[]) => {
    const mine = ++ticket.current;
    const over = () => !mounted.current || joined.current || mine !== ticket.current;
    setCode(null);
    setImage("");
    setBusy(true);
    setError("");
    setPollError("");
    // One at a time: each new code stops the one before it, so they must arrive in order.
    void inTurn(machineId, async () => {
      if (over()) return;
      if (live.current) {
        const use = await drop(live.current);
        // A phone may have used the old code just now. Then no new one is needed.
        if (use?.name) return;
        // It may have, with the old rights: a new code would hide that.
        if (use === undefined) {
          void retry(live.current);
          throw new Error("Could not stop the last code. Press New code to try again.");
        }
      }
      if (over()) return;
      const made = await remoteRequest<HostPhoneCode>(machineId, "phones.code", { allow });
      live.current = made.secret;
      if (!mounted.current || joined.current) return void await drop(made.secret);
      if (over()) return;
      const at = Date.now();
      setNow(at);
      setCode({ ...made, deadline: at + made.lasts });
    }).catch(reason => {
      if (!over()) setError(errorText(reason));
    }).finally(() => {
      if (!over()) setBusy(false);
    });
  };

  useEffect(() => {
    const allow = (allowKey ? allowKey.split("\0") : []) as HostPhoneRight[];
    ask(allow);
  }, [machineId, allowKey]);

  useEffect(() => {
    if (!code) return;
    let dead = false;
    void QRCode.toDataURL(code.link, {
      width: 720,
      margin: 2,
      errorCorrectionLevel: "L",
      color: { dark: "#000000", light: "#ffffff" },
    })
      .then(value => {
        if (!dead) setImage(value);
      })
      .catch(reason => {
        if (!dead) setError(errorText(reason));
      });
    return () => {
      dead = true;
    };
  }, [code]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!code || paired) return;
    let dead = false;
    let running = false;
    const { secret, deadline } = code;
    const poll = () => {
      if (dead || running) return;
      // A phone can join in the last second, so ask once more when time is up.
      const last = Date.now() >= deadline;
      if (last) clearInterval(timer);
      running = true;
      void remoteRequest<HostPhoneUse>(machineId, "phones.used", { secret })
        .then(use => {
          if (dead) return;
          setPollError("");
          if (use) {
            live.current = null;
            found(use);
          }
        })
        .catch(reason => {
          if (!dead && Date.now() < deadline) setPollError(errorText(reason));
        })
        .finally(() => {
          running = false;
          if (last && !dead) {
            // The code is over, so it no longer matters why the engine didn't answer.
            setPollError("");
            setChecked(secret);
          }
        });
    };
    const timer = setInterval(poll, 1000);
    poll();
    return () => {
      dead = true;
      clearInterval(timer);
    };
  }, [code, machineId, paired]);

  const left = code ? Math.max(0, Math.floor((code.deadline - now) / 1000)) : 0;
  const expired = !!code && left === 0 && checked === code.secret;
  const unreachable = serverState !== "connected" && !!serverError;
  const connecting = serverState === "connecting" && !serverError;
  const copy = () => {
    if (!code) return;
    void navigator.clipboard
      .writeText(code.link)
      .then(() => setCopied(true))
      .catch(reason => setError(errorText(reason)));
  };

  return (
    <Modal
      title={`Connect a phone to ${computerName}`}
      size="md"
      fitViewport
      minimalHeader
      onClose={onClose}
    >
      <div className="flex flex-col items-center px-6 pb-6 pt-8">
        <h3
          ref={heading}
          tabIndex={-1}
          className="text-center text-[22px] font-semibold tracking-tight text-content outline-none"
        >
          Connect a phone to {computerName}
        </h3>
        <p className="mt-1.5 text-center text-[12px] leading-relaxed text-content/50">
          Point your iPhone's camera at the code and open it in MonoCode.
          {others ? " Your other computers connect too, once they are on." : null}
        </p>

        {/* Always here, so a screen reader hears the text arrive. */}
        <p
          role="status"
          className={paired ? "mt-8 flex items-center gap-2 text-[15px] font-medium text-content" : "sr-only"}
        >
          {paired ? (
            <>
              <Check className="size-4 text-emerald-500" />
              {paired.name} is connected.
            </>
          ) : null}
        </p>

        {paired ? (
          <button type="button" className={`${button} mt-4`} onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            <div className="mt-5 flex w-fit flex-col items-center">
              <div className="relative size-96 overflow-hidden rounded-2xl bg-white p-3.5 shadow-sm">
                {image ? (
                  <img
                    src={image}
                    alt="QR code to connect a phone"
                    className={`size-full [image-rendering:pixelated] ${expired ? "opacity-15 blur-[2px]" : unreachable ? "opacity-15" : ""}`}
                  />
                ) : null}
                {expired && (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <button
                      type="button"
                      className="rounded-lg bg-black px-3 py-2 text-[13px] font-medium text-white disabled:opacity-40"
                      disabled={busy}
                      onClick={() => ask(rights)}
                    >
                      New code
                    </button>
                  </div>
                )}
              </div>
              <div className="mt-1.5 flex h-10 w-full items-center gap-2 pl-1 text-[12px] text-content/50">
                <Clock className="size-3.5 shrink-0" />
                <span className="flex-1 tabular-nums" data-testid="code-clock">
                  {code ? clock(left) : ""}
                </span>
                <button
                  type="button"
                  className={iconButton}
                  disabled={!code || expired}
                  aria-label="Copy link"
                  title="Copy link"
                  onClick={copy}
                >
                  {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
                </button>
                <button
                  type="button"
                  className={iconButton}
                  disabled={busy}
                  aria-label="New code"
                  title="New code"
                  onClick={() => ask(rights)}
                >
                  <RefreshCw className="size-3.5" />
                </button>
              </div>
            </div>

            {unreachable ? (
              <p role="alert" className="mt-2 w-full break-words text-center text-[12px] leading-relaxed text-red-400">
                {serverError}
              </p>
            ) : connecting ? (
              <p className="mt-2 text-center text-[12px] text-content/50">Connecting to the server…</p>
            ) : null}

            <div className="mt-4 flex w-full flex-col gap-2.5">
              {CHOICES.map(choice => (
                <label key={choice.right} className="flex items-center gap-2 text-[13px] text-content/70">
                  <input
                    type="checkbox"
                    checked={rights.includes(choice.right)}
                    onChange={event => setRights(current => withRight(current, choice.right, event.target.checked))}
                  />
                  {choice.label}
                </label>
              ))}
            </div>
            <p className="mt-4 text-center text-[12px] leading-relaxed text-content/45">
              {rights.includes("full")
                ? "Anyone who opens this code can control this computer. It works once."
                : "Anyone who opens this code can use this computer's chats. It works once."}
            </p>
          </>
        )}
        {!paired && (error || pollError) ? (
          <p role="alert" className="mt-4 w-full break-words text-[12px] leading-relaxed text-red-400">
            {error || pollError}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
