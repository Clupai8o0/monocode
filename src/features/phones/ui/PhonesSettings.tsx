import { useEffect, useId, useRef, useState } from "react";
import { IS_MAC } from "../../../platform/tauri/platform";
import { Plus, SmartPhone, Trash2 } from "../../../shared/ui/icons";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { remoteRequest } from "../../connections/model/connections";
import { LOCAL_ENGINE_MACHINE_ID } from "../../connections/model/localEngine";
import {
  onOldEngine,
  type HostDescriptor,
  type HostPhoneRight,
  type HostPhones,
  type RemoteMachine,
} from "../../connections/model/protocol";
import { configurePhoneHub } from "../../phoneHub/model/settings";
import { DEFAULT_RELAY } from "../model/relay";
import { ConnectPhoneDialog } from "./ConnectPhoneDialog";

const input =
  "w-full rounded-lg border border-content/15 bg-content/3 px-3 py-2 text-[13px] outline-none focus:border-content/35";
const button =
  "rounded-lg bg-selection px-3 py-2 text-[13px] font-medium hover:bg-selection-hover disabled:opacity-40";
const quiet = "px-3 py-2 text-[13px] text-content/50 hover:text-content disabled:opacity-40";

function errorText(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason);
}

function computerName(machine: RemoteMachine) {
  if (machine.id !== LOCAL_ENGINE_MACHINE_ID) return machine.name;
  return IS_MAC ? "This Mac" : "This computer";
}

function rightsText(rights: readonly HostPhoneRight[]) {
  const has = (right: HostPhoneRight) => rights.includes(right);
  const parts = ["can read"];
  if (has("chat")) parts.push("chat");
  if (has("files") && has("edit")) parts.push("open", "change files");
  else if (has("files")) parts.push("open files");
  else if (has("edit")) parts.push("change files");
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function seenText(phone: HostPhones["phones"][number], now = Date.now()) {
  if (phone.online) return "Connected now";
  if (phone.lastSeen == null) return "Not used yet";
  const date = new Date(phone.lastSeen);
  const when = date.toDateString() === new Date(now).toDateString()
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString();
  return `Last used ${when}`;
}

export function PhonesSettings({ machines, loaded }: { machines: RemoteMachine[]; loaded: boolean }) {
  const [able, setAble] = useState<ReadonlySet<string>>(new Set());
  const [asked, setAsked] = useState(false);
  const [choice, setChoice] = useState("");
  const [snapshot, setSnapshot] = useState<{ machineId: string; phones: HostPhones } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [dialog, setDialog] = useState(false);
  const [needAddress, setNeedAddress] = useState(false);
  const [relayDraft, setRelayDraft] = useState<string | undefined>(undefined);
  const [join, setJoin] = useState("");
  const alive = useRef(true);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const joinHint = useId();

  const capable = [
    ...machines.filter(machine => machine.id === LOCAL_ENGINE_MACHINE_ID && able.has(machine.id)),
    ...machines.filter(machine => machine.id !== LOCAL_ENGINE_MACHINE_ID && able.has(machine.id)),
  ];
  const fallback = capable[0]?.id ?? "";
  const chosen = choice && capable.some(machine => machine.id === choice) ? choice : fallback;
  const chosenRef = useRef(chosen);
  chosenRef.current = chosen;
  const phones = snapshot?.machineId === chosen ? snapshot.phones : undefined;
  const machine = capable.find(item => item.id === chosen);
  const relayValue = relayDraft ?? phones?.relay ?? "";

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!loaded) return;
    let dead = false;
    // The old engine is never asked; this screen offers a move instead.
    const list = machines.filter(machine => !onOldEngine(machine));
    // One that is slow or off must not hold up the others.
    void Promise.all(list.map(async item => {
      const host = await remoteRequest<HostDescriptor>(item.id, "environment.describe", {}).catch(() => null);
      if (dead) return;
      setAble(current => {
        const next = new Set(current);
        if (host?.capabilities?.includes("phones")) next.add(item.id);
        else next.delete(item.id);
        return next;
      });
    })).then(() => {
      if (!dead) setAsked(true);
    });
    return () => {
      dead = true;
    };
  }, [loaded, machines]);

  useEffect(() => {
    setError("");
    setConfirming(null);
    setRelayDraft(undefined);
    setJoin("");
    setNeedAddress(false);
    setDialog(false);
  }, [chosen]);

  useEffect(() => {
    if (!needAddress) return;
    if (detailsRef.current) detailsRef.current.open = true;
    addressRef.current?.focus();
  }, [needAddress]);

  useEffect(() => {
    if (!chosen) return;
    const machineId = chosen;
    let dead = false;
    let running = false;
    const run = () => {
      if (dead || running) return;
      running = true;
      void remoteRequest<HostPhones>(machineId, "phones.get", {})
        .then(next => {
          if (dead || !alive.current || chosenRef.current !== machineId) return;
          setSnapshot({ machineId, phones: next });
          setError("");
        })
        .catch(reason => {
          if (dead || !alive.current || chosenRef.current !== machineId) return;
          setError(errorText(reason));
        })
        .finally(() => {
          running = false;
        });
    };
    run();
    const timer = setInterval(run, 3000);
    return () => {
      dead = true;
      clearInterval(timer);
    };
  }, [chosen]);

  const apply = (machineId: string, next: HostPhones) => {
    if (!alive.current || chosenRef.current !== machineId) return;
    setSnapshot({ machineId, phones: next });
    setError("");
  };

  const setup = async (machineId: string, params: { relay?: string; join?: string; off?: boolean }) => {
    const next = await remoteRequest<HostPhones>(machineId, "phones.setup", params);
    apply(machineId, next);
    return next;
  };

  const turn = (off: boolean) => {
    void setup(chosen, { off }).catch(reason => {
      if (alive.current) setError(errorText(reason));
    });
  };

  const connect = async () => {
    if (!phones || !chosen) return;
    setError("");
    if (!phones.relay && !DEFAULT_RELAY) {
      setNeedAddress(true);
      return;
    }
    setBusy(true);
    try {
      if (!phones.relay && DEFAULT_RELAY) {
        await setup(chosen, { relay: DEFAULT_RELAY, off: false });
      } else if (phones.state === "off") {
        await setup(chosen, { off: false });
      }
      if (!alive.current || chosenRef.current !== chosen) return;
      setDialog(true);
    } catch (reason) {
      if (alive.current) setError(errorText(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const saveServer = async () => {
    if (!chosen) return;
    setBusy(true);
    setError("");
    try {
      const params: { relay: string; join?: string } = { relay: relayValue.trim() };
      if (join.trim()) params.join = join.trim();
      await setup(chosen, params);
      if (!alive.current) return;
      setJoin("");
      setRelayDraft(undefined);
      setNeedAddress(false);
    } catch (reason) {
      if (alive.current) setError(errorText(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (!chosen) return;
    setBusy(true);
    setError("");
    try {
      const next = await remoteRequest<HostPhones>(chosen, "phones.remove", { id });
      if (!alive.current || chosenRef.current !== chosen) return;
      apply(chosen, next);
      setConfirming(null);
    } catch (reason) {
      if (alive.current) setError(errorText(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const refresh = () => {
    if (!chosen) return;
    const machineId = chosen;
    void remoteRequest<HostPhones>(machineId, "phones.get", {})
      .then(next => apply(machineId, next))
      .catch(reason => {
        if (alive.current && chosenRef.current === machineId) setError(errorText(reason));
      });
  };

  const status = !phones ? ""
    : phones.state === "connected" ? "Ready for your phone."
    : phones.state === "connecting" ? (phones.error || "Connecting…")
    : phones.relay ? "Phones are switched off."
    : "No phone connected yet.";

  return (
    <section className="flex flex-col gap-5" aria-label="Your phone">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold text-content">Your phone</h2>
          <p className="mt-1 text-[12px] leading-relaxed text-content/45">
            Use this computer's chats from your phone, wherever you are. It must be awake. Everything is sealed, so the server in between can't read it.
          </p>
        </div>
        {capable.length > 0 && (
          <button
            type="button"
            className={`${button} flex shrink-0 items-center gap-2`}
            disabled={!phones || busy}
            onClick={() => void connect()}
          >
            <Plus className="size-4" aria-hidden />
            Connect a phone
          </button>
        )}
      </div>

      {asked && capable.length === 0 && (
        <p className="text-[12px] leading-relaxed text-content/45">
          Update MonoCode on your computers to connect a phone.
        </p>
      )}

      {capable.length > 1 && (
        <div className="flex items-center justify-between gap-4 text-[13px]">
          Computer
          <SearchableSelect
            label="Computer"
            variant="row"
            searchable={false}
            value={chosen}
            options={capable.map(item => ({ value: item.id, label: computerName(item) }))}
            onChange={setChoice}
          />
        </div>
      )}

      {phones && (
        <div role="status" className={`flex flex-wrap items-center gap-3 text-[12px] ${
          phones.state === "connecting" && phones.error ? "text-amber-500" : "text-content/50"
        }`}>
          <span>{status}</span>
          {phones.state === "off" && phones.relay ? (
            <button type="button" className={quiet} disabled={busy} onClick={() => turn(false)}>
              Switch on
            </button>
          ) : null}
        </div>
      )}

      {phones && phones.phones.length > 0 && (
        <div className="flex flex-col gap-1 rounded-xl border border-stroke p-2">
          {phones.phones.map(phone => (
            <div key={phone.id} className="px-2 py-2">
              <div className="flex items-center gap-3">
                <SmartPhone className="size-5 shrink-0 text-content/45" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium">{phone.name}</div>
                  <div className="mt-1 text-[12px] text-content/50">
                    {seenText(phone)} · {rightsText(phone.rights)}
                  </div>
                </div>
                <button
                  type="button"
                  className="rounded p-2 text-content/40 hover:bg-selection hover:text-content disabled:opacity-40"
                  aria-label={`Remove ${phone.name}`}
                  disabled={busy}
                  onClick={() => setConfirming(phone.id)}
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              </div>
              {confirming === phone.id && (
                <div
                  role="group"
                  aria-label={`Confirm removing ${phone.name}`}
                  className="mt-3 flex flex-col gap-3 px-1 text-[12px] leading-relaxed text-content/60"
                >
                  <p className="text-[13px] font-medium text-content">Remove {phone.name}?</p>
                  <p>It disconnects right away and needs a new code to connect again.</p>
                  <div className="flex gap-2">
                    <button type="button" className={button} disabled={busy} onClick={() => void remove(phone.id)}>
                      Remove phone
                    </button>
                    <button type="button" className={quiet} disabled={busy} onClick={() => setConfirming(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {error ? (
        <p role="alert" className="break-words text-[12px] leading-relaxed text-red-400">{error}</p>
      ) : null}

      {machine && (
        <details ref={detailsRef} className="text-[12px] text-content/45">
          <summary className="w-fit cursor-pointer">Server</summary>
          <div className="mt-4 flex max-w-md flex-col gap-3 leading-relaxed">
            <p>
              {DEFAULT_RELAY
                ? "Change it only if you run your own server."
                : "The address of your MonoCode server."}
            </p>
            {needAddress ? <p>Add your server's address first.</p> : null}
            <input
              ref={addressRef}
              aria-label="Server address"
              className={input}
              value={relayValue}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              onChange={event => setRelayDraft(event.target.value)}
            />
            <label className="flex flex-col gap-1.5 text-[13px] text-content/70">
              Join key
              <input
                type="password"
                aria-describedby={joinHint}
                className={input}
                value={join}
                autoComplete="off"
                disabled={busy}
                onChange={event => setJoin(event.target.value)}
              />
            </label>
            <p id={joinHint}>Only if your server asks for one</p>
            <button type="button" className={`${button} self-start`} disabled={busy} onClick={() => void saveServer()}>
              Save
            </button>
            {phones && phones.state !== "off" && phones.relay ? (
              <button
                type="button"
                className={`${quiet} self-start`}
                disabled={busy}
                onClick={() => turn(true)}
              >
                Switch phones off
              </button>
            ) : null}
          </div>
        </details>
      )}

      {dialog && machine && (
        <ConnectPhoneDialog
          machineId={chosen}
          computerName={computerName(machine)}
          onClose={() => setDialog(false)}
          onConnected={() => {
            if (chosen === LOCAL_ENGINE_MACHINE_ID && IS_MAC) {
              configurePhoneHub(LOCAL_ENGINE_MACHINE_ID, true);
            }
            refresh();
          }}
        />
      )}
    </section>
  );
}
