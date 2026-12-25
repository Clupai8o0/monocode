import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { Check, Clock, Copy, RefreshCw } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { remoteRequest } from "../../connections/model/connections";
import type { HostPhoneCode, HostPhoneRight, HostPhoneUse } from "../../connections/model/protocol";

const iconButton =
  "grid size-7 place-items-center rounded-md text-content/45 hover:bg-content/8 hover:text-content disabled:opacity-40";
const button =
  "rounded-lg bg-selection px-3 py-2 text-[13px] font-medium hover:bg-selection-hover disabled:opacity-40";

const RIGHTS: HostPhoneRight[] = ["chat", "files", "edit"];
const CHOICES: { right: HostPhoneRight; label: string }[] = [
  { right: "chat", label: "Send messages and answer approvals" },
  { right: "files", label: "Open files" },
  { right: "edit", label: "Change files and delete chats" },
];

function errorText(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason);
}

function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function withRight(current: HostPhoneRight[], right: HostPhoneRight, on: boolean) {
  const next = new Set(current);
  if (right === "files") {
    if (on) next.add("files");
    else {
      next.delete("files");
      next.delete("edit");
    }
  } else if (right === "edit") {
    if (on) {
      next.add("edit");
      next.add("files");
    } else next.delete("edit");
  } else if (on) next.add(right);
  else next.delete(right);
  return RIGHTS.filter(item => next.has(item));
}

export function ConnectPhoneDialog({
  machineId,
  computerName,
  onClose,
  onConnected,
}: {
  machineId: string;
  computerName: string;
  onClose: () => void;
  onConnected: () => void;
}) {
  const [rights, setRights] = useState<HostPhoneRight[]>(RIGHTS);
  const [code, setCode] = useState<HostPhoneCode | null>(null);
  const [image, setImage] = useState("");
  const [paired, setPaired] = useState<HostPhoneUse>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const ticket = useRef(0);
  const mounted = useRef(true);
  const connected = useRef(onConnected);
  connected.current = onConnected;
  const allowKey = rights.join("\0");

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const ask = (allow: HostPhoneRight[]) => {
    const mine = ++ticket.current;
    setCode(null);
    setImage("");
    setBusy(true);
    setError("");
    return remoteRequest<HostPhoneCode>(machineId, "phones.code", { allow })
      .then(next => {
        if (!mounted.current || mine !== ticket.current) return;
        setCode(next);
      })
      .catch(reason => {
        if (!mounted.current || mine !== ticket.current) return;
        setError(errorText(reason));
      })
      .finally(() => {
        if (mounted.current && mine === ticket.current) setBusy(false);
      });
  };

  useEffect(() => {
    const allow = (allowKey ? allowKey.split("\0") : []) as HostPhoneRight[];
    void ask(allow);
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
    const secret = code.secret;
    const expiresAt = code.expiresAt;
    const poll = () => {
      if (dead || running || Date.now() >= expiresAt) return;
      running = true;
      void remoteRequest<HostPhoneUse>(machineId, "phones.used", { secret })
        .then(use => {
          if (dead || Date.now() >= expiresAt) return;
          if (use) {
            setPaired(use);
            connected.current();
          }
        })
        .catch(reason => {
          if (!dead && Date.now() < expiresAt) setError(errorText(reason));
        })
        .finally(() => {
          running = false;
        });
    };
    poll();
    const timer = setInterval(() => {
      if (Date.now() >= expiresAt) {
        clearInterval(timer);
        return;
      }
      poll();
    }, 1000);
    return () => {
      dead = true;
      clearInterval(timer);
    };
  }, [code, machineId, paired]);

  const left = code ? Math.max(0, Math.floor((code.expiresAt - now) / 1000)) : 0;
  const expired = !!code && left === 0;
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
        <h3 className="text-center text-[22px] font-semibold tracking-tight text-content">
          Connect a phone to {computerName}
        </h3>
        <p className="mt-1.5 text-center text-[12px] leading-relaxed text-content/50">
          Point your iPhone's camera at the code and open it in MonoCode.
        </p>

        {paired ? (
          <div className="mt-8 flex flex-col items-center gap-4">
            <p className="flex items-center gap-2 text-[15px] font-medium text-content">
              <Check className="size-4 text-emerald-500" />
              {paired.name} is connected.
            </p>
            <button type="button" className={button} onClick={onClose}>
              Done
            </button>
          </div>
        ) : (
          <>
            <div className="mt-5 flex w-fit flex-col items-center">
              <div className="relative size-96 overflow-hidden rounded-2xl bg-white p-3.5 shadow-sm">
                {image ? (
                  <img
                    src={image}
                    alt="QR code to connect a phone"
                    className={`size-full [image-rendering:pixelated] ${expired ? "opacity-15 blur-[2px]" : ""}`}
                  />
                ) : null}
                {expired && (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <button
                      type="button"
                      className="rounded-lg bg-black px-3 py-2 text-[13px] font-medium text-white disabled:opacity-40"
                      disabled={busy}
                      onClick={() => void ask(rights)}
                    >
                      New code
                    </button>
                  </div>
                )}
              </div>
              <div className="mt-1.5 flex h-10 w-full items-center gap-2 pl-1 text-[12px] text-content/50">
                <Clock className="size-3.5 shrink-0" />
                <span className="flex-1 tabular-nums" role="status">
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
                  onClick={() => void ask(rights)}
                >
                  <RefreshCw className="size-3.5" />
                </button>
              </div>
            </div>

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
              Anyone who opens this code can use this computer's chats. It works once.
            </p>
          </>
        )}
        {error ? (
          <p role="alert" className="mt-4 w-full break-words text-[12px] leading-relaxed text-red-400">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
