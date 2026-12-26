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
import { configurePhoneHub, readPhoneHubConfig, usePhoneHubConfig } from "../../phoneHub/model/settings";
import { allowOnOthers } from "../model/phoneMachines";
import { DEFAULT_RELAY } from "../model/relay";
import { phonesChanged, setConnectsAll, useConnectsAll } from "../model/usePhoneMachines";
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

function listed(parts: readonly string[]) {
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function rightsText(rights: readonly HostPhoneRight[]) {
  const has = (right: HostPhoneRight) => rights.includes(right);
  if (has("full")) return "full control";
  const parts = ["can read"];
  if (has("chat")) parts.push("chat", "answer approvals");
  if (has("files") && has("edit")) parts.push("open", "change files");
  else if (has("files")) parts.push("open files");
  else if (has("edit")) parts.push("change files");
  if (has("edit")) parts.push("delete chats");
  return listed(parts);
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
  /** Whether each computer that has answered can do phones. */
  const [answers, setAnswers] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [silent, setSilent] = useState<ReadonlySet<string>>(new Set());
  const [choice, setChoice] = useState("");
  const [snapshot, setSnapshot] = useState<{ machineId: string; phones: HostPhones } | null>(null);
  const [refreshError, setRefreshError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [dialog, setDialog] = useState<string | null>(null);
  const [needAddress, setNeedAddress] = useState(false);
  const [relayDraft, setRelayDraft] = useState<string | undefined>(undefined);
  const [join, setJoin] = useState("");
  const alive = useRef(true);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const connectRef = useRef<HTMLButtonElement>(null);
  /** Moves with every change, so a list read before it is thrown away. */
  const changes = useRef(0);
  const asking = useRef(new Set<string>());
  const silentRef = useRef(silent);
  silentRef.current = silent;
  const machinesRef = useRef(machines);
  machinesRef.current = machines;
  const joinHint = useId();
  const hub = usePhoneHubConfig();
  const connectsAll = useConnectsAll();
  /** The phones of each of the other computers, to name the ones a phone is on. */
  const [elsewhere, setElsewhere] = useState<ReadonlyMap<string, HostPhones>>(new Map());

  const able = (machine: RemoteMachine) => answers.get(machine.id) === true;
  const capable = [
    ...machines.filter(machine => machine.id === LOCAL_ENGINE_MACHINE_ID && able(machine)),
    ...machines.filter(machine => machine.id !== LOCAL_ENGINE_MACHINE_ID && able(machine)),
  ];
  const waiting = machines.some(machine => !onOldEngine(machine) && !answers.has(machine.id) && !silent.has(machine.id));
  const tooOld = machines.some(machine => onOldEngine(machine) || answers.get(machine.id) === false);
  const unanswered = machines.filter(machine => silent.has(machine.id) && !able(machine));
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

  const describe = async (item: RemoteMachine) => {
    if (asking.current.has(item.id)) return;
    asking.current.add(item.id);
    const host = await remoteRequest<HostDescriptor>(item.id, "environment.describe", {}).catch(reason => {
      console.warn("[phones] No answer from", item.name, reason);
      return null;
    });
    asking.current.delete(item.id);
    if (!alive.current) return;
    // No answer says nothing new, so an earlier yes stays.
    if (host) {
      setAnswers(current => new Map(current).set(item.id, !!host.capabilities?.includes("phones")));
    }
    setSilent(current => {
      const next = new Set(current);
      if (host) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  };

  useEffect(() => {
    if (!loaded) return;
    // The old engine is never asked; this screen offers a move instead.
    // One that is slow or off must not hold up the others.
    for (const item of machines) {
      if (!onOldEngine(item)) void describe(item);
    }
  }, [loaded, machines]);

  useEffect(() => {
    const timer = setInterval(() => {
      for (const item of machinesRef.current) {
        if (silentRef.current.has(item.id)) void describe(item);
      }
    }, 15_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    setRefreshError("");
    setActionError("");
    setConfirming(null);
    setRelayDraft(undefined);
    setJoin("");
    setNeedAddress(false);
    setDialog(null);
  }, [chosen]);

  useEffect(() => {
    if (!needAddress) return;
    if (detailsRef.current) detailsRef.current.open = true;
    addressRef.current?.focus();
  }, [needAddress]);

  const places = chosen === LOCAL_ENGINE_MACHINE_ID && phones?.phones.length
    ? JSON.stringify([phones.join, phones.phones.map(phone => phone.machines)]) : "";
  useEffect(() => {
    if (!places) return;
    for (const item of machines) {
      if (item.id === LOCAL_ENGINE_MACHINE_ID || !answers.get(item.id)) continue;
      void remoteRequest<HostPhones>(item.id, "phones.get", {}).then(next => {
        if (alive.current) setElsewhere(current => new Map(current).set(item.id, next));
      }).catch(reason => console.warn("[phones] No answer from", item.name, reason));
    }
  }, [places, machines, answers]);

  const current = (machineId: string) => alive.current && chosenRef.current === machineId;

  const load = (machineId: string) => {
    const before = changes.current;
    const stale = () => !current(machineId) || changes.current !== before;
    return remoteRequest<HostPhones>(machineId, "phones.get", {})
      .then(next => {
        if (stale()) return;
        setSnapshot({ machineId, phones: next });
        setRefreshError("");
      })
      .catch(reason => {
        if (!stale()) setRefreshError(errorText(reason));
      });
  };

  useEffect(() => {
    if (!chosen) return;
    const machineId = chosen;
    let running = false;
    const run = () => {
      if (running) return;
      running = true;
      void load(machineId).finally(() => {
        running = false;
      });
    };
    run();
    const timer = setInterval(run, 3000);
    return () => clearInterval(timer);
  }, [chosen]);

  const change = async (machineId: string, method: string, params: object) => {
    changes.current++;
    const next = await remoteRequest<HostPhones>(machineId, method, params);
    changes.current++;
    if (current(machineId)) {
      setSnapshot({ machineId, phones: next });
      setRefreshError("");
    }
    return next;
  };

  const setup = (machineId: string, params: { relay?: string; join?: string; off?: boolean }) =>
    change(machineId, "phones.setup", params);

  const failed = (machineId: string, reason: unknown) => {
    if (current(machineId)) setActionError(errorText(reason));
  };

  const turn = (off: boolean) => {
    const machineId = chosen;
    setActionError("");
    void setup(machineId, { off }).catch(reason => failed(machineId, reason));
  };

  const connect = async () => {
    if (!phones || !chosen) return;
    setActionError("");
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
      if (!current(chosen)) return;
      // Another computer answering late must not take the dialog's place.
      setChoice(chosen);
      setDialog(chosen);
    } catch (reason) {
      failed(chosen, reason);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const saveServer = async () => {
    if (!chosen) return;
    setBusy(true);
    setActionError("");
    try {
      const params: { relay: string; join?: string } = { relay: relayValue.trim() };
      if (join.trim()) params.join = join.trim();
      await setup(chosen, params);
      if (!current(chosen)) return;
      setJoin("");
      setRelayDraft(undefined);
      setNeedAddress(false);
    } catch (reason) {
      failed(chosen, reason);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (!chosen) return;
    setBusy(true);
    setActionError("");
    try {
      await change(chosen, "phones.remove", { id });
      phonesChanged();
      if (current(chosen)) setConfirming(null);
    } catch (reason) {
      failed(chosen, reason);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  /** Full control goes with the phone, so it changes on the person's other computers too. */
  const allowFull = async (phone: HostPhones["phones"][number], full: boolean) => {
    const machineId = chosen;
    const allow: HostPhoneRight[] = ["chat", "files", "edit"];
    if (full) allow.push("full");
    if (phone.rights.includes("clients")) allow.push("clients");
    setBusy(true);
    setActionError("");
    try {
      const next = await change(machineId, "phones.allow", { id: phone.id, allow });
      const changed = next.phones.find(({ id }) => id === phone.id);
      const missed = changed && fromHere
        ? await allowOnOthers(remoteRequest, others.filter(item => !onOldEngine(item) && answers.get(item.id) !== false),
          changed, allow)
        : [];
      if (missed.length && current(machineId)) {
        setActionError(`Couldn't change it on ${listed(missed)}. Try again when ${missed.length > 1 ? "they are" : "it is"} on.`);
      }
    } catch (reason) {
      failed(machineId, reason);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  /** Only on the computer the person is looking at: each has its own client projects. */
  const showClients = async (phone: HostPhones["phones"][number], show: boolean) => {
    const machineId = chosen;
    const allow: HostPhoneRight[] = phone.rights.filter(right => right !== "clients");
    if (show) allow.push("clients");
    setBusy(true);
    setActionError("");
    try {
      await change(machineId, "phones.allow", { id: phone.id, allow });
    } catch (reason) {
      failed(machineId, reason);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  /** A phone just joined, so lists read before now are out of date. */
  const refresh = (machineId: string) => {
    changes.current++;
    void load(machineId);
  };

  const otherHub = IS_MAC && hub.enabled && hub.machineId !== LOCAL_ENGINE_MACHINE_ID;
  const sendFromHere = () => {
    setActionError("");
    try {
      configurePhoneHub(LOCAL_ENGINE_MACHINE_ID, true);
    } catch (reason) {
      console.warn("[phones] Could not save the phone settings", reason);
      setActionError("Couldn’t save the change on this Mac.");
    }
  };

  const paired = (machineId: string) => {
    if (machineId === LOCAL_ENGINE_MACHINE_ID && IS_MAC) {
      const saved = readPhoneHubConfig();
      // Another computer already sending is the person's choice.
      if (!saved.enabled || saved.machineId === LOCAL_ENGINE_MACHINE_ID) sendFromHere();
    }
    refresh(machineId);
    phonesChanged();
  };

  const others = machines.filter(item => item.id !== LOCAL_ENGINE_MACHINE_ID);
  const fromHere = chosen === LOCAL_ENGINE_MACHINE_ID && others.length > 0;
  /** Where else a phone is, on the computers that answered. */
  const placesOf = (phone: HostPhones["phones"][number]) => !fromHere ? [] : others.flatMap(item => {
    const there = elsewhere.get(item.id);
    const place = phone.machines?.find(({ room, device }) =>
      room === there?.room && there.phones.some(({ id }) => id === device));
    return place ? [{ item, device: place.device }] : [];
  });
  /** A join key is never passed on, so the person has to give it to these. */
  const keyless = phones?.join ? others.filter(item => elsewhere.get(item.id)?.relay === undefined && elsewhere.has(item.id))
    .map(item => item.name) : [];
  const outdated = others.filter(item => onOldEngine(item) || answers.get(item.id) === false).map(item => item.name);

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
            ref={connectRef}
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

      {loaded && !waiting && tooOld && capable.length === 0 && (
        <p className="text-[12px] leading-relaxed text-content/45">
          Update MonoCode on your computers to connect a phone.
        </p>
      )}

      {unanswered.map(item => (
        <p key={item.id} className="text-[12px] leading-relaxed text-content/45">
          {computerName(item)} isn't answering.
        </p>
      ))}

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
                  {placesOf(phone).length > 0 ? (
                    <div className="mt-1 text-[12px] text-content/50">
                      Also on {listed(placesOf(phone).map(({ item }) => item.name))}
                    </div>
                  ) : null}
                  <label className="mt-2 flex w-fit items-start gap-2 text-[12px] text-content/70">
                    <input
                      type="checkbox"
                      aria-label={`Full control for ${phone.name}`}
                      checked={phone.rights.includes("full")}
                      disabled={busy}
                      onChange={event => void allowFull(phone, event.target.checked)}
                    />
                    Full control: add projects and use the terminal
                  </label>
                  {phones.clients || phone.rights.includes("clients") ? (
                    <label className="mt-2 flex w-fit items-start gap-2 text-[12px] text-content/70">
                      <input
                        type="checkbox"
                        aria-label={`Client projects on ${phone.name}`}
                        checked={phone.rights.includes("clients")}
                        disabled={busy}
                        onChange={event => void showClients(phone, event.target.checked)}
                      />
                      Client projects: show the ones on this computer
                    </label>
                  ) : null}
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
                  <p>
                    It disconnects right away and needs a new code to connect again.
                    {phone.machines || phone.unsure ? " It is removed from your other computers too." : null}
                  </p>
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

      {fromHere && phones && (
        <label className="flex items-start gap-2 text-[13px] text-content/70">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={connectsAll}
            onChange={event => setConnectsAll(event.target.checked)}
          />
          <span>
            Connect phones to my other computers too
            <span className="mt-1 block text-[12px] leading-relaxed text-content/45">
              One code is enough for all of them. One that is off connects when it's back.
              {connectsAll && outdated.length ? ` Update MonoCode on ${listed(outdated)} first.` : null}
              {connectsAll && keyless.length ? ` Give ${listed(keyless)} your server's join key first, under Server.` : null}
            </span>
          </span>
        </label>
      )}

      {chosen === LOCAL_ENGINE_MACHINE_ID && otherHub && phones && phones.phones.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-1 text-[12px] leading-relaxed text-content/50">
          <span>
            This Mac's open chats go to your phone through{" "}
            {machines.find(item => item.id === hub.machineId)?.name ?? "another computer"}.
          </span>
          <button type="button" className={quiet} onClick={sendFromHere}>
            Send them from this Mac instead
          </button>
        </div>
      )}

      {[actionError, refreshError].map((message, index) => message ? (
        <p key={index} role="alert" className="break-words text-[12px] leading-relaxed text-red-400">{message}</p>
      ) : null)}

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

      {dialog === chosen && machine && (
        <ConnectPhoneDialog
          key={chosen}
          machineId={chosen}
          computerName={computerName(machine)}
          serverState={phones?.state}
          serverError={phones?.error}
          others={fromHere && connectsAll}
          onClose={() => {
            setDialog(null);
            connectRef.current?.focus();
          }}
          onConnected={() => paired(chosen)}
        />
      )}
    </section>
  );
}
