import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { CloudUpload, Loader, Trash2 } from "../../../shared/ui/icons";
import { refreshRemoteMachines } from "../../connections/model/connections";
import type { SshSetup } from "../../connections/model/protocol";
import {
  cloudCreate,
  cloudDelete,
  cloudForget,
  FORGET_UNCHECKED,
  cloudOffers,
  cloudSaveTokens,
  cloudStatus,
  CLOUD_LOCATIONS,
  formatCloudMoney,
  formatOfferPrice,
  type CloudOffer,
  type CloudServerView,
  type CloudStatus,
  type CloudUnknownServer,
} from "../model/cloudApi";

const input =
  "w-full rounded-lg border border-content/15 bg-content/3 px-3 py-2 text-[13px] outline-none focus:border-content/35";
const button =
  "rounded-lg bg-selection px-3 py-2 text-[13px] font-medium hover:bg-selection-hover disabled:opacity-40";

function serverAgeHours(createdAt: number): number {
  return Math.max(1, Math.ceil((Date.now() / 1000 - createdAt) / 3600));
}

function formatServerAge(createdAt: number): string {
  const hours = serverAgeHours(createdAt);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day" : `${days} days`;
}

function ServerRow({
  server,
  onDelete,
  onForget,
  onForceForget,
  confirming,
  setConfirming,
  deleting,
  busy,
}: {
  server: CloudServerView | CloudUnknownServer;
  onDelete: () => void;
  onForget?: () => void;
  /** Shown once Hetzner couldn't confirm the server is gone. */
  onForceForget?: () => void;
  confirming: boolean;
  setConfirming: (value: boolean) => void;
  deleting: boolean;
  busy: boolean;
}) {
  const priced = "priceHourly" in server && "createdAt" in server;
  const cost = priced
    ? formatCloudMoney(
        serverAgeHours(server.createdAt) * server.priceHourly,
        server.currency,
      )
    : null;
  return (
    <div>
      <div className="flex items-center gap-3 px-4 py-4">
        <CloudUpload className="size-5 shrink-0 text-content/45" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium">{server.name}</div>
          <div className="mt-1 truncate text-[12px] text-content/45">
            {server.serverType} · {server.location}
            {server.ip ? ` · ${server.ip}` : ""}
          </div>
          {priced ? (
            <div className="mt-1 text-[12px] text-content/50">
              {formatServerAge(server.createdAt)} · {cost} so far
            </div>
          ) : null}
        </div>
        <button
          type="button"
          disabled={busy || deleting}
          className="rounded p-2 text-content/40 hover:bg-selection hover:text-content disabled:opacity-40"
          aria-label={`Delete ${server.name}`}
          title="Delete server…"
          onClick={() => setConfirming(true)}
        >
          <Trash2 className="size-4" />
        </button>
      </div>
      {confirming && (
        <div
          role="group"
          aria-label={`Confirm deleting ${server.name}`}
          className="flex flex-col gap-3 rounded-lg bg-content/3 px-4 py-4 text-[12px] leading-relaxed text-content/60"
        >
          <p className="text-[13px] font-medium text-content">
            Delete {server.name}?
          </p>
          <p>
            This removes the server from Hetzner and deletes its keys and local
            files. Any saved machine using it is removed from this desktop.
          </p>
          {onForget ? (
            <p className="text-content/45">
              Already deleted it in the Hetzner console? Remove it from the list
              only.
            </p>
          ) : null}
          {onForceForget ? (
            <p className="text-content/45">
              Hetzner couldn't check it. Remove it anyway only if you are sure
              it is deleted. If it still runs, it shows under "Also on your
              Hetzner account" once a working token for its project is saved.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={button}
              disabled={deleting}
              onClick={() => void onDelete()}
            >
              Delete server
            </button>
            {onForget ? (
              <button
                type="button"
                className="px-3 py-2 text-[13px] text-content/60 hover:text-content"
                disabled={deleting}
                onClick={onForget}
              >
                Remove from list only
              </button>
            ) : null}
            {onForceForget ? (
              <button
                type="button"
                className="px-3 py-2 text-[13px] text-content/60 hover:text-content"
                disabled={deleting}
                onClick={onForceForget}
              >
                Remove anyway
              </button>
            ) : null}
            <button
              type="button"
              className="px-3 py-2 text-[13px] text-content/50"
              disabled={deleting}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function CloudMachines() {
  const [status, setStatus] = useState<CloudStatus>({
    hasHetznerToken: false,
    hasClaudeToken: false,
    servers: [],
    unknown: [],
  });
  const [hetznerInput, setHetznerInput] = useState("");
  const [claudeInput, setClaudeInput] = useState("");
  const [savingTokens, setSavingTokens] = useState(false);
  // Counts Hetzner token saves, so the offers load again with the new token.
  const [hetznerTokenSaves, setHetznerTokenSaves] = useState(0);
  const [location, setLocation] = useState("sin");
  const [offers, setOffers] = useState<CloudOffer[]>([]);
  const [offersLoading, setOffersLoading] = useState(false);
  const [selectedType, setSelectedType] = useState("");
  const [serverName, setServerName] = useState("");
  const [repo, setRepo] = useState("");
  const [jobId, setJobId] = useState<string>();
  const [job, setJob] = useState<SshSetup>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<number>();
  const [deletingId, setDeletingId] = useState<number>();
  const [forceForgetId, setForceForgetId] = useState<number>();
  const alive = useRef(true);
  const currentJob = useRef<string | undefined>(undefined);
  const progress = useRef<HTMLDivElement>(null);

  const refreshStatus = async () => {
    try {
      const next = await cloudStatus();
      if (alive.current) setStatus(next);
    } catch (reason) {
      if (alive.current) setError(String(reason));
    }
  };

  useEffect(() => {
    alive.current = true;
    void refreshStatus();
    const timer = setInterval(() => void refreshStatus(), 30_000);
    return () => {
      alive.current = false;
      clearInterval(timer);
      if (currentJob.current)
        void invoke("remote_ssh_cancel", { jobId: currentJob.current }).catch(
          () => {},
        );
    };
  }, []);

  useEffect(() => {
    if (!status.hasHetznerToken) {
      setOffers([]);
      return;
    }
    let disposed = false;
    // Drop the old location's prices so Create can't quote them while the
    // new list loads or after it fails.
    setOffers([]);
    setOffersLoading(true);
    setError("");
    void cloudOffers(location)
      .then((list) => {
        if (disposed) return;
        setOffers(list);
        setSelectedType((current) =>
          list.some((offer) => offer.name === current)
            ? current
            : (list[0]?.name ?? ""),
        );
      })
      .catch((reason) => {
        if (!disposed) setError(String(reason));
      })
      .finally(() => {
        if (!disposed) setOffersLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [location, status.hasHetznerToken, hetznerTokenSaves]);

  useEffect(() => {
    if (!jobId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await invoke<SshSetup>("remote_ssh_poll", { jobId });
        if (disposed) return;
        setJob(next);
        if (next.done) {
          currentJob.current = undefined;
          setBusy(false);
          setJobId(undefined);
          if (next.error) setError(next.error);
          else if (next.machine) {
            setNotice(
              `${next.machine.name} is ready. Open folder on a machine → /home/monocode/work`,
            );
          }
          // After a failure too: a server that could not be deleted again still bills and must show.
          void refreshStatus();
          refreshRemoteMachines();
          return;
        }
      } catch (reason) {
        if (disposed) return;
        setError(String(reason));
        void invoke("remote_ssh_cancel", { jobId }).catch(() => {});
        currentJob.current = undefined;
        setBusy(false);
        setJobId(undefined);
        return;
      }
      timer = setTimeout(() => void poll(), 400);
    };
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [jobId]);

  useEffect(() => {
    if (job?.message)
      progress.current?.scrollIntoView?.({
        block: "nearest",
        behavior: "smooth",
      });
  }, [job?.message]);

  const selectedOffer = offers.find((offer) => offer.name === selectedType);

  const saveTokens = async () => {
    setSavingTokens(true);
    setError("");
    setNotice("");
    try {
      await cloudSaveTokens({
        hetznerToken: hetznerInput.trim() || null,
        claudeToken: claudeInput.trim() || null,
      });
      if (hetznerInput.trim()) setHetznerTokenSaves((count) => count + 1);
      setHetznerInput("");
      setClaudeInput("");
      await refreshStatus();
      setNotice("Tokens saved.");
    } catch (reason) {
      setError(String(reason));
    } finally {
      if (alive.current) setSavingTokens(false);
    }
  };

  const create = async () => {
    if (!selectedOffer || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setJob(undefined);
    try {
      const id = await cloudCreate({
        serverType: selectedOffer.name,
        location,
        ...(serverName.trim() ? { name: serverName.trim() } : {}),
        ...(repo.trim() ? { repo: repo.trim() } : {}),
      });
      if (!alive.current) {
        await invoke("remote_ssh_cancel", { jobId: id });
        return;
      }
      currentJob.current = id;
      setJobId(id);
    } catch (reason) {
      if (alive.current) {
        setError(String(reason));
        setBusy(false);
      }
    }
  };

  const deleteServer = async (serverId: number) => {
    setDeletingId(serverId);
    setForceForgetId(undefined);
    setError("");
    setNotice("");
    try {
      await cloudDelete(serverId);
      setConfirmDelete(undefined);
      await refreshStatus();
      refreshRemoteMachines();
      setNotice("Server deleted.");
    } catch (reason) {
      setError(String(reason));
    } finally {
      if (alive.current) setDeletingId(undefined);
    }
  };

  const forgetServer = async (serverId: number, force = false) => {
    setDeletingId(serverId);
    setError("");
    setNotice("");
    try {
      await cloudForget(serverId, force);
      setForceForgetId(undefined);
      setConfirmDelete(undefined);
      await refreshStatus();
      refreshRemoteMachines();
      setNotice("Removed from the list.");
    } catch (reason) {
      const message = String(reason);
      setError(message);
      setForceForgetId(
        message.startsWith(FORGET_UNCHECKED) ? serverId : undefined,
      );
    } finally {
      if (alive.current) setDeletingId(undefined);
    }
  };

  const tokensReady = status.hasHetznerToken && status.hasClaudeToken;

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h3 className="text-[14px] font-medium">Rent a Hetzner server</h3>
        <p className="mt-1 text-[12px] leading-relaxed text-content/45">
          MonoCode creates the server, connects over SSH, and installs Claude
          Code. Billing is on your Hetzner account.
        </p>
      </div>

      <details
        className="flex flex-col gap-3"
        open={!status.hasHetznerToken || !status.hasClaudeToken}
      >
        <summary className="cursor-pointer text-[12px] text-content/65">
          API tokens
          {status.hasHetznerToken && status.hasClaudeToken ? " · saved" : ""}
        </summary>
        <div className="mt-3 flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-[12px] text-content/65">
            Hetzner API token
            {status.hasHetznerToken ? (
              <span className="text-[11px] text-emerald-500">Saved</span>
            ) : null}
            <input
              type="password"
              aria-label="Hetzner API token"
              autoComplete="off"
              disabled={savingTokens || busy}
              className={input}
              value={hetznerInput}
              onChange={(event) => setHetznerInput(event.target.value)}
              placeholder={
                status.hasHetznerToken ? "Replace or leave blank to keep" : ""
              }
            />
          </label>
          <p className="text-[11px] leading-relaxed text-content/45">
            Hetzner Cloud Console → Security → API tokens (Read &amp; Write).
          </p>
          <label className="flex flex-col gap-1.5 text-[12px] text-content/65">
            Claude token
            {status.hasClaudeToken ? (
              <span className="text-[11px] text-emerald-500">Saved</span>
            ) : null}
            <input
              type="password"
              aria-label="Claude token"
              autoComplete="off"
              disabled={savingTokens || busy}
              className={input}
              value={claudeInput}
              onChange={(event) => setClaudeInput(event.target.value)}
              placeholder={
                status.hasClaudeToken ? "Replace or leave blank to keep" : ""
              }
            />
          </label>
          <p className="text-[11px] leading-relaxed text-content/45">
            Run{" "}
            <code className="rounded bg-content/10 px-1">
              claude setup-token
            </code>{" "}
            on this Mac.
          </p>
          <button
            type="button"
            className={`${button} self-start`}
            disabled={
              savingTokens ||
              busy ||
              (!hetznerInput.trim() && !claudeInput.trim())
            }
            onClick={() => void saveTokens()}
          >
            {savingTokens ? "Saving…" : "Save tokens"}
          </button>
        </div>
      </details>

      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1.5 text-[12px] text-content/65">
          Location
          <select
            disabled={busy || offersLoading}
            className={input}
            value={location}
            onChange={(event) => setLocation(event.target.value)}
          >
            {CLOUD_LOCATIONS.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label} ({entry.id})
              </option>
            ))}
          </select>
        </label>

        {offersLoading ? (
          <p className="text-[12px] text-content/45">Loading server types…</p>
        ) : offers.length > 0 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-[12px] text-content/65">Server type</legend>
            <div className="flex flex-col gap-2">
              {offers.map((offer) => (
                <label
                  key={offer.name}
                  className={`flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2 text-[12px] ${
                    selectedType === offer.name
                      ? "bg-content/5"
                      : "hover:bg-content/3"
                  }`}
                >
                  <input
                    type="radio"
                    name="cloud-offer"
                    value={offer.name}
                    className="mt-1"
                    disabled={busy}
                    checked={selectedType === offer.name}
                    onChange={() => setSelectedType(offer.name)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="font-medium text-content">
                      {offer.name}
                    </span>
                    <span className="mt-0.5 block text-content/50">
                      {offer.cores} cores · {offer.memoryGb} GB RAM ·{" "}
                      {offer.diskGb} GB disk · {formatOfferPrice(offer)}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}

        <label className="flex flex-col gap-1.5 text-[12px] text-content/65">
          Name <span className="text-content/45">(optional)</span>
          <input
            disabled={busy}
            className={input}
            value={serverName}
            onChange={(event) => setServerName(event.target.value)}
            placeholder="Defaults to type and location"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-[12px] text-content/65">
          Public Git repo <span className="text-content/45">(optional)</span>
          <input
            disabled={busy}
            className={input}
            value={repo}
            onChange={(event) => setRepo(event.target.value)}
            placeholder="https://github.com/org/repo"
            autoComplete="off"
            spellCheck={false}
          />
        </label>

        <button
          type="button"
          className={`${button} self-start`}
          disabled={!tokensReady || !selectedOffer || busy || savingTokens}
          onClick={() => void create()}
        >
          {busy
            ? "Creating…"
            : selectedOffer
              ? `Create and connect (${formatCloudMoney(selectedOffer.priceHourly, selectedOffer.currency)}/h)`
              : "Create and connect"}
        </button>
      </div>

      {busy && jobId && (
        <div
          className="flex flex-col gap-3 rounded-xl bg-content/3 p-4"
          role="status"
          ref={progress}
        >
          <div className="flex items-center gap-2 text-[13px]">
            <Loader className="size-4 animate-spin" />
            {job?.message ?? "Starting…"}
          </div>
          <button
            type="button"
            className="self-start text-[12px] text-content/50 hover:text-content"
            onClick={() => {
              if (jobId)
                void invoke("remote_ssh_cancel", { jobId }).catch((reason) =>
                  setError(String(reason)),
                );
            }}
          >
            Cancel
          </button>
        </div>
      )}

      {status.servers.length > 0 ? (
        <div>
          <p className="mb-2 text-[12px] font-medium text-content">
            Your cloud servers
          </p>
          <div className="flex flex-col gap-2">
            {status.servers.map((server) => (
              <ServerRow
                key={server.serverId}
                server={server}
                busy={busy || deletingId !== undefined}
                confirming={confirmDelete === server.serverId}
                setConfirming={(value) => {
                  setConfirmDelete(value ? server.serverId : undefined);
                  setForceForgetId(undefined);
                }}
                deleting={deletingId === server.serverId}
                onDelete={() => void deleteServer(server.serverId)}
                onForget={() => void forgetServer(server.serverId)}
                onForceForget={
                  forceForgetId === server.serverId
                    ? () => void forgetServer(server.serverId, true)
                    : undefined
                }
              />
            ))}
          </div>
        </div>
      ) : null}

      {status.unknown.length > 0 ? (
        <div>
          <p className="mb-2 text-[12px] font-medium text-content">
            Also on your Hetzner account
          </p>
          <div className="flex flex-col gap-2">
            {status.unknown.map((server) => (
              <ServerRow
                key={server.serverId}
                server={server}
                busy={busy || deletingId !== undefined}
                confirming={confirmDelete === server.serverId}
                setConfirming={(value) =>
                  setConfirmDelete(value ? server.serverId : undefined)
                }
                deleting={deletingId === server.serverId}
                onDelete={() => void deleteServer(server.serverId)}
              />
            ))}
          </div>
        </div>
      ) : null}

      {status.apiError ? (
        <p className="text-[12px] text-amber-500/90">{status.apiError}</p>
      ) : null}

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
    </div>
  );
}
