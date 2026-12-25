import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { DEFAULT_PORT, HOST_DIR_NAME } from "../../../../host/identity";
import {
  ChevronRight,
  Internet,
  Loader,
  Plus,
  Trash2,
} from "../../../shared/ui/icons";
import { CloudMachines } from "../../cloud/ui/CloudMachines";
import { PhoneHubSettings } from "../../phoneHub/ui/PhoneHubSettings";
import { PhonesSettings } from "../../phones/ui/PhonesSettings";
import {
  connectMachine,
  disconnectMachine,
  refreshRemoteMachines,
  remoteRequest,
  secretReferenceError,
  useRemoteMachines,
} from "../model/connections";
import {
  compareVersions,
  holdMachineUpkeep,
  setMachineUpdates,
  upkeepLine,
  useMachineUpdatesOn,
  useUpkeepNotes,
} from "../model/machineUpkeep";
import {
  REMOTE_PROVIDERS,
  onOldEngine,
  type HostDescriptor,
  type RemoteMachine,
  type SshSetup,
} from "../model/protocol";

const field =
  "rounded-lg border border-content/15 bg-content/3 px-3 py-2 text-[13px] outline-none focus:border-content/35";
const input = `w-full ${field}`;
const button =
  "rounded-lg bg-selection px-3 py-2 text-[13px] font-medium hover:bg-selection-hover disabled:opacity-40";

const lastSeenKey = "monocode.connections.lastSeen";
type MachineStatus = {
  label: string;
  online: boolean;
  needsUpdate?: boolean;
  secrets?: boolean;
  // null means the host answered without a build. undefined means no reply yet.
  build?: HostDescriptor["build"] | null;
  platform?: HostDescriptor["platform"];
};

class JobStillRunning extends Error {}

function readLastSeen(): Record<string, number> {
  try {
    const saved = JSON.parse(localStorage.getItem(lastSeenKey) ?? "{}");
    return Object.fromEntries(
      Object.entries<number>(saved).filter(([, at]) => Number.isFinite(at)),
    );
  } catch {
    return {};
  }
}

function lastSeenAgo(at: number) {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return "just now";
  const [count, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 1_440
        ? [Math.floor(minutes / 60), "hour"]
        : [Math.floor(minutes / 1_440), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

type SecretCheck = { tokenPresent: boolean; results: Record<string, string> };
type SecretRef = { name: string; ref: string };

function MachineSecrets({
  machineId,
  busy,
  grant,
}: {
  machineId: string;
  busy: boolean;
  grant: (days: number, replace: boolean) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState("");
  const [days, setDays] = useState(7);
  const [check, setCheck] = useState<SecretCheck>();
  const [refs, setRefs] = useState<SecretRef[]>([]);
  const [name, setName] = useState("");
  const [ref, setRef] = useState("");
  const [error, setError] = useState("");
  const disabled = busy || !!pending;
  // The message may carry a note about an account created before the conflict.
  const conflict = error.startsWith(
    "This machine already has a 1Password token. Choose Replace to swap it.",
  );

  // Fetch only on open and after changes. The ten-second machine poll never reads secrets.
  const refresh = async (change?: () => Promise<void>, message = "Saving…") => {
    if (disabled) return;
    setError("");
    try {
      if (change) {
        setPending(message);
        await change();
      }
      setPending("Checking 1Password…");
      setCheck(undefined);
      setRefs(await remoteRequest<SecretRef[]>(machineId, "secrets.list"));
      setCheck(await remoteRequest<SecretCheck>(machineId, "secrets.check"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPending("");
    }
  };

  return (
    <div className="px-4 pb-4 pl-12 text-[12px]">
      <button
        type="button"
        className="flex items-center gap-1 py-1 font-medium text-content/70 hover:text-content disabled:opacity-40"
        aria-expanded={open}
        disabled={!open && disabled}
        onClick={() => {
          setOpen(!open);
          if (!open) void refresh();
        }}
      >
        <ChevronRight className={`size-3.5 ${open ? "rotate-90" : ""}`} />
        Secrets
      </button>
      {open && (
        <div className="mt-2 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto text-content/70" role="status">
              {pending ||
                (check
                  ? !check.tokenPresent
                    ? "1Password: not set up"
                    : Object.values(check.results).includes(
                          "1Password refused the token",
                        )
                      ? "1Password: token refused or expired · replace access"
                      : Object.keys(check.results).length
                        ? "1Password: connected"
                        : "1Password: token present"
                  : "1Password: check failed")}
            </span>
            <select
              aria-label="Access duration"
              className={field}
              value={days}
              disabled={disabled}
              onChange={(event) => setDays(Number(event.target.value))}
            >
              <option value="1">1 day</option>
              <option value="7">7 days</option>
              <option value="30">30 days</option>
            </select>
            <button
              type="button"
              className={button}
              disabled={disabled || !check}
              onClick={() =>
                void refresh(
                  () => grant(days, conflict || !!check?.tokenPresent),
                  "Waiting for 1Password…",
                )
              }
            >
              {conflict
                ? "Replace"
                : check?.tokenPresent
                  ? "Replace 1Password access"
                  : "Give 1Password access"}
            </button>
          </div>
          <p className="leading-relaxed text-content/60">
            Creates a 1Password service account that can only read the Agents
            vault and expires after {days} {days === 1 ? "day" : "days"}. Touch
            ID will ask.
          </p>
          {refs.map(({ name, ref }) => {
            const result = check?.results[name];
            return (
              <div key={name} className="flex items-center gap-3">
                <div className="min-w-0 flex-1 break-words">
                  <code>
                    {name} → {ref}
                  </code>
                  {result && (
                    <span
                      className={`ml-2 ${result === "ok" ? "text-content/60" : "text-red-400"}`}
                    >
                      {result}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${name}`}
                  className="shrink-0 py-1 text-content/60 hover:text-content disabled:opacity-40"
                  disabled={disabled}
                  onClick={() =>
                    void refresh(() =>
                      remoteRequest(machineId, "secrets.remove", { name }),
                    )
                  }
                >
                  Remove
                </button>
              </div>
            );
          })}
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (disabled) return;
              const problem = secretReferenceError(name, ref);
              if (problem) {
                setError(problem);
                return;
              }
              void refresh(async () => {
                await remoteRequest(machineId, "secrets.set", { name, ref });
                setName("");
                setRef("");
              });
            }}
          >
            <label className="flex min-w-0 flex-[1_1_8rem] flex-col gap-1.5 text-content/70">
              Name
              <input
                className={input}
                disabled={disabled}
                value={name}
                placeholder="API_KEY"
                onChange={(event) => setName(event.target.value)}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
              />
            </label>
            <label className="flex min-w-0 flex-[2_1_14rem] flex-col gap-1.5 text-content/70">
              1Password reference
              <input
                className={input}
                disabled={disabled}
                value={ref}
                placeholder="op://Agents/item/field"
                onChange={(event) => setRef(event.target.value)}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
              />
            </label>
            <button className={button} disabled={disabled}>
              Add
            </button>
          </form>
          {error && (
            <p role="alert" className="break-words text-red-400">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function ConnectionsSettings() {
  const { machines, loaded } = useRemoteMachines();
  const hasNextSsh = machines.some(
    (machine) => machine.ssh && !onOldEngine(machine),
  );
  const upkeep = useUpkeepNotes();
  const updatesOn = useMachineUpdatesOn();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [sshHosts, setSshHosts] = useState<string[]>([]);
  const [port, setPort] = useState("");
  const [jobId, setJobId] = useState<string>();
  const [job, setJob] = useState<SshSetup>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [answer, setAnswer] = useState("");
  const [answering, setAnswering] = useState(false);
  const [status, setStatus] = useState<Record<string, MachineStatus>>({});
  const [bundle, setBundle] = useState<{
    version: string;
    id: string | null;
  } | null>(null);
  const [lastSeen, setLastSeen] = useState(readLastSeen);
  const [batchProgress, setBatchProgress] = useState("");
  const [batchErrors, setBatchErrors] = useState<string[]>([]);
  const [removing, setRemoving] = useState<string>();
  const [revoking, setRevoking] = useState(false);
  const [url, setUrl] = useState(`http://127.0.0.1:${DEFAULT_PORT}`);
  const [token, setToken] = useState("");
  const alive = useRef(true);
  const currentJob = useRef<string | undefined>(undefined);
  const submitting = useRef(false);
  const cancelled = useRef(false);
  const progress = useRef<HTMLDivElement>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (currentJob.current)
        void invoke("remote_ssh_cancel", { jobId: currentJob.current }).catch(
          () => {},
        );
    };
  }, []);
  useEffect(() => {
    if (!adding) {
      setSshHosts([]);
      return;
    }
    let disposed = false;
    void invoke<string[]>("remote_ssh_hosts")
      .then((hosts) => {
        if (!disposed && Array.isArray(hosts)) setSshHosts(hosts);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [adding]);
  useEffect(() => {
    if (!hasNextSsh) return;
    void invoke<{ version: string; id: string | null }>("remote_host_build")
      .then(setBundle)
      .catch(() => setBundle(null));
  }, [hasNextSsh]);
  useEffect(() => {
    if (!Object.keys(lastSeen).length) return;
    try {
      localStorage.setItem(lastSeenKey, JSON.stringify(lastSeen));
    } catch {
      // Keep showing sightings in this window if storage is unavailable.
    }
  }, [lastSeen]);
  useEffect(() => {
    setAnswer("");
    setAnswering(false);
    if (job?.prompt)
      progress.current?.scrollIntoView?.({
        block: "nearest",
        behavior: "smooth",
      });
  }, [job?.prompt?.id]);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (!busy)
        await Promise.all(
          machines.map(async (machine) => {
            // Never send requests to the old engine; offer the move instead.
            if (onOldEngine(machine)) {
              if (!disposed)
                setStatus((current) => ({
                  ...current,
                  [machine.id]: {
                    online: false,
                    label:
                      "Added by an older MonoCode · move it to the new engine to use it",
                  },
                }));
              return;
            }
            let label = "Connected";
            try {
              const host = await remoteRequest<HostDescriptor>(
                machine.id,
                "environment.describe",
                { supportedProviders: REMOTE_PROVIDERS },
              );
              if (host.environmentId !== machine.environmentId)
                throw new Error("Host identity changed");
              if (!host.providers.length)
                label = "Connected · install a supported provider on the host";
              const update =
                !host.capabilities?.includes("workspace.run") ||
                !host.capabilities?.includes("git.worktreeCreate");
              if (update)
                label =
                  "Connected · host update needed for Explorer and Changes";
              if (disposed) return;
              setStatus((current) => ({
                ...current,
                [machine.id]: {
                  label,
                  online: true,
                  secrets: host.capabilities?.includes("secrets"),
                  needsUpdate: update,
                  build: host.build ?? null,
                  platform: host.platform,
                },
              }));
              if (machine.ssh) {
                const at = Date.now();
                setLastSeen((current) => ({ ...current, [machine.id]: at }));
              }
            } catch {
              if (!disposed)
                setStatus((current) => ({
                  ...current,
                  [machine.id]: {
                    ...current[machine.id],
                    online: false,
                    label: "Offline · reconnect to check access",
                  },
                }));
            }
          }),
        );
      if (!disposed) timer = setTimeout(() => void check(), 10_000);
    };
    void check();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [machines, busy]);
  const rows = machines.map((machine) => {
    const check = status[machine.id];
    const next = machine.ssh && !onOldEngine(machine);
    const build = check?.build;
    // Windows hosts install a release download, not this app's bundled engine,
    // so only Unix hosts can be compared by build ID.
    const comparable =
      !!bundle?.id && build !== undefined && check?.platform !== "win32";
    const order = build && bundle ? compareVersions(build.version, bundle.version) : -1;
    const behind = comparable && order <= 0 && build?.id !== bundle?.id;
    let engine = "Engine version unknown · update to see it";
    if (build) {
      engine = `Engine ${build.version}`;
      if (comparable) {
        engine +=
          order > 0
            ? " · newer than this app"
            : behind
              ? " · update available"
              : " · up to date";
      }
    }
    const note = next ? upkeep[machine.id] : undefined;
    return {
      machine,
      upkeep: upkeepLine(note),
      // Its own update or restart is under way: a second one would cross it.
      tended: note?.kind === "updating" || note?.kind === "starting",
      engine: next && build !== undefined ? engine : undefined,
      seen: next ? lastSeen[machine.id] : undefined,
      needsUpdate: check?.needsUpdate || behind,
      secrets:
        next &&
        machine.ssh?.remotePort !== 3774 &&
        check?.online &&
        check.secrets,
      updateAll:
        next && behind && check?.online && note?.kind !== "updating" && note?.kind !== "starting",
    };
  });
  const behind = rows.filter((row) => row.updateAll).map((row) => row.machine);

  // Starting the native job only returns its ID. Keep ownership until it settles.
  const begin = async (machine?: RemoteMachine, upgrade = false) => {
    const id = machine
      ? await invoke<string>("remote_ssh_reconnect", {
          machineId: machine.id,
          ...(upgrade ? { upgrade: true } : {}),
        })
      : await invoke<string>("remote_ssh_begin", {
          target: target.trim(),
          name: name.trim(),
          port: port ? Number(port) : null,
        });
    if (!alive.current) {
      await invoke("remote_ssh_cancel", { jobId: id });
      return;
    }
    currentJob.current = id;
    setJobId(id);
    const waitForJob = async () => {
      while (alive.current) {
        const next = await invoke<SshSetup>("remote_ssh_poll", { jobId: id });
        if (!alive.current) return;
        if (next.done) return next;
        setJob(next);
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
    };
    try {
      return await waitForJob();
    } catch (reason) {
      // Cancellation sets a flag. The native slot stays busy until the job ends.
      const ended = await invoke("remote_ssh_cancel", { jobId: id })
        .then(waitForJob)
        .then(
          (job) => !!job,
          () => false,
        );
      // Another update would fail while the native slot is still taken.
      if (!ended && alive.current) throw new JobStillRunning(String(reason));
      throw reason;
    } finally {
      currentJob.current = undefined;
      if (alive.current) {
        setJobId(undefined);
        setJob(undefined);
        setAnswer("");
      }
    }
  };
  const run = async (
    target?: RemoteMachine | RemoteMachine[],
    upgrade = false,
  ) => {
    if (submitting.current) return;
    submitting.current = true;
    cancelled.current = false;
    setBusy(true);
    setError("");
    setBatchErrors([]);
    setNotice("");
    const batch = Array.isArray(target);
    const targets = batch ? target : [target];
    // What a person starts comes first: nothing is begun by itself meanwhile.
    const release = holdMachineUpkeep();
    try {
      for (const [index, machine] of targets.entries()) {
        if (!alive.current || cancelled.current) break;
        if (batch && machine)
          setBatchProgress(
            `Updating ${machine.name} (${index + 1} of ${targets.length})…`,
          );
        try {
          const next = await begin(machine, upgrade);
          if (!alive.current || !next) return;
          if (next.error) throw next.error;
          if (!next.machine) continue;
          const connected = next.machine;
          if (!machine) {
            setAdding(false);
            setTarget("");
            setName("");
            setPort("");
          }
          if (!batch)
            setNotice(
              upgrade
                ? `${connected.name} was updated and reconnected.`
                : `${connected.name} is connected. To work on it, click + next to Projects in the project rail and choose Open folder on a machine.`,
            );
          setStatus((current) => ({
            ...current,
            [connected.id]: { label: "Connected", online: true },
          }));
          refreshRemoteMachines();
        } catch (reason) {
          if (!alive.current) return;
          if (batch && machine)
            setBatchErrors((errors) => [
              ...errors,
              `${machine.name}: ${String(reason)}`,
            ]);
          else setError(String(reason));
          if (reason instanceof JobStillRunning) {
            if (batch) setError("Stopped the updates: the last one may still be running.");
            break;
          }
        }
      }
    } finally {
      release();
      submitting.current = false;
      if (alive.current) {
        setBatchProgress("");
        setBusy(false);
      }
    }
  };
  const respond = async (value: string) => {
    if (!jobId || !job?.prompt || answering) return;
    setAnswering(true);
    setError("");
    try {
      await invoke("remote_ssh_answer", {
        jobId,
        promptId: job.prompt.id,
        answer: value,
      });
      setAnswer("");
    } catch (reason) {
      setError(String(reason));
      setAnswering(false);
    }
  };
  const remove = async (machine: RemoteMachine, revoke: boolean) => {
    setError("");
    setNotice("");
    setRevoking(true);
    try {
      if (revoke) {
        try {
          await remoteRequest(machine.id, "devices.revokeSelf");
        } catch (reason) {
          throw new Error(
            `Could not revoke access, so ${machine.name} was not removed: ${String(reason)}. Reconnect and try again, or remove it from this desktop only and revoke it on the host with monocode-host devices and monocode-host revoke <device-id>.`,
          );
        }
      }
      await disconnectMachine(machine.id);
      setRemoving(undefined);
      setNotice(
        revoke
          ? `${machine.name} was removed and this desktop's access was revoked. The host and its sessions keep running.`
          : `${machine.name} was removed from this desktop. The host and its sessions keep running, and it still accepts this desktop's credential.`,
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (alive.current) setRevoking(false);
    }
  };
  return (
    <div data-setting-id="remote-machines" className="flex flex-col gap-5">
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold text-content">
            Your machines
          </h2>
          <p className="mt-1 text-[12px] leading-relaxed text-content/45">
            Run agents on another computer and return to them from your laptop.
            The host keeps working when you close MonoCode here.
          </p>
        </div>
        {!adding && (
          <button
            className={`${button} flex shrink-0 items-center gap-2`}
            disabled={busy}
            onClick={() => {
              setAdding(true);
              setError("");
              setBatchErrors([]);
              setNotice("");
            }}
          >
            <Plus className="size-4" /> Add machine
          </button>
        )}
      </div>
      {hasNextSsh && (
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="text-[13px] text-content">
              Automatic updates
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-content/45">
              A machine gets this app's engine by itself once no chat is running
              on it. One that stops answering is started again either way.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-label="Automatic updates"
            aria-checked={updatesOn}
            data-machine-updates-switch=""
            onClick={() => setMachineUpdates(!updatesOn)}
            className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors ${
              updatesOn ? "bg-accent" : "bg-content/20"
            }`}
          >
            <span
              className={`absolute top-0.5 size-4 rounded-full bg-white transition-[left] ${
                updatesOn ? "left-4.5" : "left-0.5"
              }`}
            />
          </button>
        </div>
      )}
      {(batchProgress || behind.length > 0) && (
        <button
          className={`${button} max-w-full self-start break-words`}
          disabled={busy || revoking}
          title="Updating restarts each host and interrupts active agent turns."
          aria-live="polite"
          onClick={() => void run(behind, true)}
        >
          {batchProgress || `Update all (${behind.length})`}
        </button>
      )}
      {batchErrors.length > 0 && (
        <p
          role="alert"
          className="whitespace-pre-wrap break-words text-[12px] text-red-400"
        >
          {batchErrors.join("\n")}
        </p>
      )}
      {machines.length > 0 ? (
        <div className="divide-y divide-stroke overflow-hidden rounded-xl border border-stroke">
          {rows.map(({ machine, engine, seen, needsUpdate, secrets, ...row }) => (
            <div key={machine.id}>
              <div className="flex items-center gap-3 px-4 py-4">
                <Internet className="size-5 shrink-0 text-content/45" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium">
                    {machine.name}
                  </div>
                  <div className="mt-1 truncate text-[12px] text-content/45">
                    {machine.ssh
                      ? machine.ssh.identity
                        ? "Cloud server"
                        : `SSH · ${machine.ssh.target}${machine.ssh.port ? ` · port ${machine.ssh.port}` : ""}`
                      : machine.endpoint}
                  </div>
                  <div className="mt-1 text-[12px] text-content/50">
                    {status[machine.id]?.label ?? "Checking connection…"}
                  </div>
                  {engine && (
                    <div className="mt-1 text-[12px] text-content/60">
                      {engine}
                    </div>
                  )}
                  {row.upkeep && (
                    <div
                      className="mt-1 break-words text-[12px] text-content/60"
                      aria-live="polite"
                    >
                      {row.upkeep}
                    </div>
                  )}
                  {seen !== undefined && (
                    <div className="mt-1 text-[11px] text-content/45">
                      Last seen {lastSeenAgo(seen)}
                    </div>
                  )}
                  {onOldEngine(machine) ? (
                    <div className="mt-1 text-[11px] text-content/45">
                      Moving installs the new engine beside the old one and
                      pairs this desktop again. The old engine keeps running.
                    </div>
                  ) : machine.ssh && needsUpdate ? (
                    <div className="mt-1 text-[11px] text-content/45">
                      Updating restarts the host and interrupts active agent
                      turns.
                    </div>
                  ) : null}
                </div>
                {machine.ssh && onOldEngine(machine) ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      className={button}
                      disabled={busy}
                      onClick={() => void run(machine, true)}
                    >
                      Move to new engine
                    </button>
                  </div>
                ) : machine.ssh ? (
                  <div className="flex shrink-0 items-center gap-2">
                    {needsUpdate ? (
                      <button
                        className={button}
                        disabled={busy || row.tended}
                        title="Installs the matching host and restarts it. Active agent turns will be interrupted."
                        onClick={() => void run(machine, true)}
                      >
                        Update Host
                      </button>
                    ) : null}
                    <button
                      className={button}
                      disabled={busy || row.tended}
                      onClick={() => void run(machine)}
                    >
                      Reconnect
                    </button>
                  </div>
                ) : null}
                <button
                  disabled={busy || revoking}
                  className="rounded p-2 text-content/40 hover:bg-selection hover:text-content disabled:opacity-40"
                  aria-label={`Remove ${machine.name}`}
                  title="Remove connection…"
                  onClick={() => {
                    setError("");
                    setBatchErrors([]);
                    setRemoving(machine.id);
                  }}
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
              {secrets && (
                <MachineSecrets
                  machineId={machine.id}
                  busy={busy || revoking}
                  grant={async (days, replace) => {
                    setBusy(true);
                    try {
                      await invoke("remote_op_grant", {
                        machineId: machine.id,
                        days,
                        replace,
                      });
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              )}
              {removing === machine.id && (
                <div
                  role="group"
                  aria-label={`Confirm removing ${machine.name}`}
                  className="flex flex-col gap-3 border-t border-stroke bg-content/3 px-4 py-4 text-[12px] leading-relaxed text-content/60"
                >
                  <p className="text-[13px] font-medium text-content">
                    Remove {machine.name} from this desktop?
                  </p>
                  {machine.ssh?.identity ? (
                    <p>
                      This closes this desktop’s connection to the cloud
                      server. The server keeps running and keeps billing, and
                      this connection cannot be added again. To stop paying
                      for it, delete it in the “Rent a Hetzner server” section
                      instead.
                    </p>
                  ) : (
                    <p>
                      This closes this desktop’s connection to the machine. It
                      does not stop the host, and its sessions keep running and
                      stay on that machine. You can add it again later.
                    </p>
                  )}
                  {onOldEngine(machine) ? (
                    <p>
                      This connection points at the old engine, which this app
                      does not manage. Removing it leaves the old engine, its
                      sessions and this desktop’s credential there as they are.
                      Manage the old engine from the old MonoCode app.
                    </p>
                  ) : (
                    <>
                      <p>
                        Removing alone leaves this desktop’s credential valid on
                        the host. Revoke access to invalidate it first; the
                        machine must be reachable.
                      </p>
                      <p>
                        To stop the host and turn off its background service,
                        run{" "}
                        <code className="rounded bg-content/10 px-1">
                          ~/{HOST_DIR_NAME}/bin/monocode-host service uninstall
                        </code>{" "}
                        on that machine (
                        <code className="rounded bg-content/10 px-1">
                          %USERPROFILE%\{HOST_DIR_NAME}\bin\monocode-host.cmd
                          service uninstall
                        </code>{" "}
                        on Windows). Its sessions and history are kept.
                      </p>
                    </>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {onOldEngine(machine) ? null : (
                      <button
                        className={button}
                        disabled={busy || revoking}
                        onClick={() => void remove(machine, true)}
                      >
                        Revoke access and remove
                      </button>
                    )}
                    <button
                      className={button}
                      disabled={busy || revoking}
                      onClick={() => void remove(machine, false)}
                    >
                      Remove from this desktop only
                    </button>
                    <button
                      className="px-3 py-2 text-[13px] text-content/50"
                      disabled={revoking}
                      onClick={() => setRemoving(undefined)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : loaded && !adding ? (
        <div className="rounded-xl border border-dashed border-content/15 px-5 py-8 text-center text-[13px] text-content/45">
          Add your always-on Windows, Mac, or Linux machine to get started.
        </div>
      ) : null}
      <CloudMachines />
      {adding && (
        <form
          className="flex flex-col gap-4 rounded-xl border border-stroke p-5"
          onSubmit={(event) => {
            event.preventDefault();
            void run();
          }}
        >
          <div className="flex items-center justify-between">
            <h3 className="text-[14px] font-medium">Connect through SSH</h3>
            <span className="rounded bg-selection px-2 py-1 text-[11px] text-content/60">
              SSH
            </span>
          </div>
          <label className="flex flex-col gap-1.5 text-[12px] text-content/65">
            SSH address
            <input
              autoFocus
              required
              disabled={busy}
              className={input}
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              placeholder="user@my-mac-mini or an SSH alias"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          {sshHosts.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-content/65">
              <span>From your SSH config:</span>
              {sshHosts.map((host) => (
                <button
                  key={host}
                  type="button"
                  disabled={busy}
                  className="rounded-lg border border-content/15 bg-content/3 px-2 py-1 text-[12px] hover:bg-selection disabled:opacity-40"
                  onClick={() => setTarget(host)}
                >
                  {host}
                </button>
              ))}
            </div>
          )}
          <label className="flex flex-col gap-1.5 text-[12px] text-content/65">
            Name <span className="sr-only">(optional)</span>
            <input
              disabled={busy}
              className={input}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Optional, e.g. Home Mac mini"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
            />
          </label>
          <details className="text-[12px] text-content/50">
            <summary className="cursor-pointer">Advanced</summary>
            <label className="mt-3 flex max-w-40 flex-col gap-1.5">
              SSH port
              <input
                disabled={busy}
                type="number"
                min={1}
                max={65535}
                className={input}
                value={port}
                onChange={(event) => setPort(event.target.value)}
                placeholder="From SSH config"
              />
            </label>
          </details>
          <p className="text-[12px] leading-relaxed text-content/45">
            MonoCode installs and starts its background host, then connects
            securely. Your SSH keys and config are used automatically. Enable
            SSH on the host and sign in to Codex or Claude Code there. On
            Windows and Mac, keep the host’s desktop account signed in and the
            machine awake. Locking the desktop is fine.
          </p>
          <p className="text-[12px] leading-relaxed text-content/45">
            On Linux, setup installs a systemd user service and turns on
            lingering for your account (
            <code className="rounded bg-content/10 px-1">
              loginctl enable-linger
            </code>
            ), so the host and your other user services keep running after you
            log out. Without systemd, as in many containers and microVMs, the
            host runs as a background process instead and is started again when
            you reconnect. The host keeps running until you stop it on that
            machine; removing it here only disconnects this desktop.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              className="px-3 py-2 text-[13px] text-content/50"
              onClick={() => setAdding(false)}
            >
              Cancel
            </button>
            <button className={button} disabled={busy || !target.trim()}>
              {busy ? "Connecting…" : "Connect"}
            </button>
          </div>
        </form>
      )}
      {busy && jobId && (
        <div
          className="flex flex-col gap-3 rounded-xl border border-stroke p-5"
          role="status"
          ref={progress}
        >
          <div className="flex items-center gap-2 text-[13px]">
            <Loader className="size-4 animate-spin" />
            {job?.message ?? "Starting connection…"}
          </div>
          {job?.prompt && (
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void respond(job.prompt!.confirm ? "yes" : answer);
              }}
            >
              <p className="whitespace-pre-wrap break-words text-[12px] leading-relaxed text-content/70">
                {job.prompt.message}
              </p>
              {!job.prompt.confirm && (
                <input
                  key={job.prompt.id}
                  autoFocus
                  type="password"
                  aria-label="SSH password or passphrase"
                  autoComplete="off"
                  disabled={answering}
                  className={input}
                  value={answer}
                  onChange={(event) => setAnswer(event.target.value)}
                />
              )}
              <div className="flex gap-2">
                <button className={button} disabled={answering}>
                  {job.prompt.confirm ? "Trust host and continue" : "Continue"}
                </button>
                {job.prompt.confirm && (
                  <button
                    type="button"
                    className={button}
                    disabled={answering}
                    onClick={() => void respond("no")}
                  >
                    Reject
                  </button>
                )}
              </div>
            </form>
          )}
          <button
            type="button"
            className="self-start text-[12px] text-content/50 hover:text-content"
            onClick={() => {
              cancelled.current = true;
              if (jobId)
                void invoke("remote_ssh_cancel", { jobId }).catch((reason) =>
                  setError(String(reason)),
                );
            }}
          >
            {batchProgress ? "Cancel updates" : "Cancel connection"}
          </button>
        </div>
      )}
      {error && (
        <p
          role="alert"
          className="whitespace-pre-wrap break-words rounded-lg bg-red-500/5 p-3 text-[12px] leading-relaxed text-red-400"
        >
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-[13px] text-emerald-500">
          {notice}
        </p>
      )}
      <details className="text-[12px] text-content/45">
        <summary className="cursor-pointer">
          Connect to an existing host by URL
        </summary>
        <form
          className="mt-4 flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            setBusy(true);
            setError("");
            setBatchErrors([]);
            void connectMachine("", url, token)
              .then((machine) => {
                setToken("");
                setNotice(`${machine.name} is connected.`);
              })
              .catch((reason) => setError(String(reason)))
              .finally(() => setBusy(false));
          }}
        >
          <label>
            Host URL
            <input
              required
              disabled={busy}
              className={`${input} mt-1`}
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
          <label>
            Device token
            <input
              required
              disabled={busy}
              type="password"
              autoComplete="off"
              className={`${input} mt-1`}
              value={token}
              onChange={(event) => setToken(event.target.value)}
            />
          </label>
          <button className={`${button} self-start`} disabled={busy}>
            Connect by URL
          </button>
        </form>
      </details>
      <PhonesSettings machines={machines} loaded={loaded} />
      <PhoneHubSettings machines={machines} loaded={loaded} />
    </div>
  );
}
