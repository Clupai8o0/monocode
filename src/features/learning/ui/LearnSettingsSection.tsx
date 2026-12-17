import { useEffect, useRef, useState } from "react";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { useRemoteMachines } from "../../connections/model/connections";
import type { LearnSettingsControls } from "../../settings/ui/SettingsView";
import { syncStatus } from "../../sync/model/scheduler";
import { syncLearnHubNow, useHubSync } from "../model/hubSync";
import { saveLearnSettings, useLearnSettings } from "../model/learnSettings";
import { usePacks } from "../model/packs";
import type { HubSyncStatus, NotionCache, PacksSnapshot } from "../model/types";
import { parseNotionId } from "../notion/api";
import { notionClearToken, notionSetToken, notionStatus, tauriNotionTransport } from "../notion/client";
import { seedSteps, setupProgressDatabase, type SetupResult } from "../notion/setup";
import { useNotionCache } from "../notion/sync";
import { Buddy } from "./buddy/Buddy";
import { resolveHemisphere, seasonalHat } from "./buddy/seasons";
import { useChooseCoursesFolder } from "./index";
import { matchesDatabase, timeAgo } from "./syncStatus";

const seasons = [
  ["santa", "Dec"], ["shades", "Summer"], ["leaf", "Autumn"],
  ["beanie", "Winter"], ["flower", "Spring"], ["pumpkin", "31 Oct"],
] as const;

export function LearnSettingsSection({ Group, Row, Toggle, Segmented }: LearnSettingsControls)
{
  const settings = useLearnSettings();
  const { choose, error } = useChooseCoursesFolder();
  const [draft, setDraft] = useState<string>();
  const hat = settings.seasonal
    ? seasonalHat(new Date(), resolveHemisphere(settings.hemisphere))
    : null;
  return (
    <>
      <Group
        title="Companion"
        description="A small friend that peeks in from the corner, cheers you on and tells you what's waiting."
      >
        <Row label="Show companion" description="Peeks up on Learn and Play tabs.">
          <Toggle label="Show companion" on={settings.companion}
            onChange={(companion) => saveLearnSettings({ companion })} />
        </Row>
        <Row label="Style" description="Smooth, like the clupai site. Or pixel, like your Monos.">
          {(["smooth", "pixel"] as const).map((look) => (
            <button
              type="button"
              key={look}
              aria-pressed={look === settings.companionStyle}
              onClick={() => saveLearnSettings({ companionStyle: look })}
              className="w-32 max-w-[47%] overflow-hidden rounded-xl border border-content/10 pb-1.5 text-xs hover:bg-selection-subtle aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent"
            >
              <span className="mb-2 flex h-[70px] items-end justify-center overflow-hidden">
                <Buddy look={look} mood="happy" size={60} hat={hat} />
              </span>
              {look === "smooth" ? "Smooth" : "Pixel"}
            </button>
          ))}
        </Row>
        <Row label={
          <>
            Seasonal looks
            <div className="mt-1 text-xs font-normal leading-relaxed text-content/45">
              Dresses up for the time of year.{hat === "santa" && " A holiday hat until 1 January."}
            </div>
            <div className="mt-4 flex flex-wrap gap-x-2 gap-y-3">
              {seasons.map(([look, label]) => (
                <div className="flex w-16 flex-col items-center gap-1 text-[11px] font-normal text-content/55" key={look}>
                  <Buddy look={settings.companionStyle} size={44} mood="happy" hat={look} />
                  {label}
                </div>
              ))}
            </div>
          </>
        }>
          <Toggle label="Seasonal looks" on={settings.seasonal}
            onChange={(seasonal) => saveLearnSettings({ seasonal })} />
        </Row>
        <Row label="Talks" description="How often it says something. Quiet still shows it, without words.">
          <Segmented
            label="Talks"
            value={settings.talk}
            options={[
              { value: "often", label: "Often" },
              { value: "sometimes", label: "Sometimes" },
              { value: "quiet", label: "Quiet" },
            ]}
            onChange={(talk) => saveLearnSettings({ talk })}
          />
        </Row>
      </Group>
      <Group title="Courses">
        <Row label={
          <>
            Courses folder
            <div className="mt-1 text-xs font-normal break-all text-content/55">{settings.folder || "No folder selected"}</div>
            {error && <div role="alert" className="text-xs text-diff-del-fg">{error}</div>}
          </>
        }>
          <SecondaryButton onClick={choose}>Choose</SecondaryButton>
        </Row>
        <Row label="Room behind Learn" description="The pixel study room behind the Learn page.">
          <Toggle label="Room behind Learn" on={settings.room}
            onChange={(room) => saveLearnSettings({ room })} />
        </Row>
        <Row label="New cards a day" description="Add up to 50 new cards to your daily review.">
          <input
            aria-label="New cards a day"
            type="number"
            min={0}
            max={50}
            value={draft ?? settings.newPerDay}
            className="w-16 rounded-md border border-content/15 bg-transparent px-2 py-1 text-sm tabular-nums"
            onChange={(event) => {
              const { value, valueAsNumber } = event.currentTarget;
              setDraft(value);
              if (Number.isFinite(valueAsNumber)) {
                saveLearnSettings({ newPerDay: Math.max(0, Math.min(50, Math.floor(valueAsNumber))) });
              }
            }}
            onBlur={() => setDraft(undefined)}
          />
        </Row>
      </Group>
      <PhoneSettings Group={Group} Row={Row} hub={settings.hub} />
      <NotionSettings Group={Group} Row={Row} database={settings.notionDatabase} />
    </>
  );
}

type Controls = Pick<LearnSettingsControls, "Group" | "Row">;

const field = "h-8 w-48 max-w-full min-w-0 rounded-md border border-content/15 bg-background-base px-2 text-[13px] focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50";

function hubMessage({ unsent, lastSynced, error }: HubSyncStatus)
{
  if (error) {
    return error;
  }
  if (unsent) {
    return `${unsent} answer${unsent === 1 ? "" : "s"} waiting`;
  }
  return lastSynced ? `Synced ${timeAgo(lastSynced)}` : "Not synced yet";
}

function PhoneSettings({ Group, Row, hub }: Controls & { hub: string })
{
  const { machines, loaded } = useRemoteMachines();
  const status = useHubSync();
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState("");
  const suggested = !hub && syncStatus().machineId;
  const suggestion = machines.find(machine => machine.id === suggested);
  const missing = hub && !machines.some(machine => machine.id === hub);

  async function sync()
  {
    setSyncing(true);
    setError("");
    try {
      await syncLearnHubNow();
    } catch (err) {
      setError(message(err));
    } finally {
      setSyncing(false);
    }
  }

  return (
    <Group title="Phone">
      <Row label="Hub" description={machines.length
        ? "Share cards and progress with your phone."
        : loaded ? "Pair a machine in Connections first." : "Looking for paired machines…"}>
        <select aria-label="Phone hub" className={field} value={hub} disabled={syncing}
          onChange={event => {
            setError("");
            saveLearnSettings({ hub: event.currentTarget.value });
          }}>
          <option value="">Off</option>
          {missing && <option value={hub}>{loaded ? "No longer paired" : "Loading…"}</option>}
          {machines.map(machine => <option key={machine.id} value={machine.id}>{machine.name}</option>)}
        </select>
        {suggestion && (
          <SecondaryButton onClick={() => saveLearnSettings({ hub: suggestion.id })}>
            Use {suggestion.name}
          </SecondaryButton>
        )}
      </Row>
      {hub && (
        <Row label={<span role="status">{error || (status.machineId === hub ? hubMessage(status) : "Not synced yet")}</span>}>
          <SecondaryButton disabled={syncing || !!missing} onClick={sync}>
            {syncing ? "Syncing…" : "Sync now"}
          </SecondaryButton>
        </Row>
      )}
    </Group>
  );
}

function message(error: unknown)
{
  return error instanceof Error ? error.message : String(error);
}

function setupSummary({ created, viewErrors }: SetupResult, steps: number)
{
  const parts = [];
  if (created.includes("database")) {
    parts.push("Learn progress");
  }
  for (const [name, plural] of [["view", "views"], ["property", "properties"]]) {
    const count = created.filter(item => item.startsWith(name + ":")).length;
    if (count) {
      parts.push(`${count} ${count === 1 ? name : plural}`);
    }
  }
  if (steps) {
    parts.push(`${steps} step${steps === 1 ? "" : "s"}`);
  }
  return [parts.length ? `Created ${parts.join(", ")}` : "Learn progress is up to date", ...viewErrors].join(" · ");
}

function readStatus(cache: NotionCache, database: string)
{
  if (!database) {
    return "Paste a Notion database link.";
  }
  const matches = matchesDatabase(cache, database);
  // A failed first read has an error but no rows or database id yet.
  if (cache.error && (!cache.databaseId || matches)) {
    return cache.error;
  }
  return matches && cache.readAt ? `Last read ${timeAgo(cache.readAt)}` : "Not read yet";
}

function setupHint({ status, packs }: PacksSnapshot)
{
  if (status === "loading" || status === "cached") {
    return "Reading courses…";
  }
  if (status === "error") {
    return "Check the courses folder above.";
  }
  return packs.length ? "Paste a page link to add your course steps." : "Choose a folder with courses above to add steps.";
}

function NotionSettings({ Group, Row, database }: Controls & { database: string })
{
  const cache = useNotionCache();
  const snapshot = usePacks();
  const { packs, status, folder } = snapshot;
  const creating = useRef(false);
  const [connected, setConnected] = useState<boolean>();
  const [token, setToken] = useState("");
  const [draft, setDraft] = useState<string>();
  const [page, setPage] = useState("");
  const [busy, setBusy] = useState<"token" | "create">();
  const [error, setError] = useState("");
  const [summary, setSummary] = useState("");
  const link = (draft ?? database).trim();
  const databaseId = link ? parseNotionId(link) : "";
  const parentPageId = page.trim() ? parseNotionId(page.trim()) : "";
  const ready = status === "ready" && packs.length > 0;

  // A slow setup must not seed a different folder or replace a newer selection.
  useEffect(() => () => { creating.current = false; }, [database, folder]);

  useEffect(() => {
    let live = true;
    void notionStatus().then(result => {
      if (live) {
        setConnected(result.connected);
      }
    }).catch(err => {
      if (live) {
        setConnected(false);
        setError(message(err));
      }
    });
    return () => { live = false; };
  }, []);

  async function changeToken()
  {
    setBusy("token");
    setError("");
    try {
      const result = connected ? await notionClearToken() : await notionSetToken(token.trim());
      setConnected(result.connected);
      setToken("");
      if (connected && !result.connected) {
        save("");
      }
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(undefined);
    }
  }

  function save(id: string, result = "")
  {
    saveLearnSettings({ notionDatabase: id });
    setDraft(undefined);
    setPage("");
    setError("");
    setSummary(result);
  }

  async function create()
  {
    if (!parentPageId || !ready) {
      return;
    }
    creating.current = true;
    setBusy("create");
    setError("");
    try {
      const ids = await setupProgressDatabase(tauriNotionTransport, { parentPageId });
      if (!creating.current) {
        return;
      }
      const seeded = await seedSteps(tauriNotionTransport, ids, packs.map(p => p.pack));
      if (creating.current) {
        save(ids.databaseId, setupSummary(ids, seeded.created));
      }
    } catch (err) {
      if (creating.current) {
        setError(message(err));
      }
    } finally {
      creating.current = false;
      setBusy(undefined);
    }
  }

  return (
    <Group title="Notion">
      <Row label={connected ? "Connected" : "Notion token"}>
        {!connected && (
          <input type="password" aria-label="Notion token" autoComplete="off" className={field}
            value={token} disabled={!!busy || connected === undefined}
            onChange={event => setToken(event.currentTarget.value)} />
        )}
        <SecondaryButton disabled={!!busy || (!connected && !token.trim())} onClick={changeToken}>
          {connected
            ? (busy === "token" ? "Disconnecting…" : "Disconnect")
            : (busy === "token" ? "Connecting…" : "Connect")}
        </SecondaryButton>
      </Row>
      {connected && (
        <Row label="Progress database" description={readStatus(cache, database)}>
          <input className={field} aria-label="Progress database" aria-invalid={databaseId === null}
            value={draft ?? database} disabled={!!busy} onChange={event => setDraft(event.currentTarget.value)} />
          <SecondaryButton disabled={!!busy || databaseId === null || databaseId === database}
            onClick={() => databaseId !== null && save(databaseId)}>Save</SecondaryButton>
          {databaseId === null && <span role="alert" className="text-xs text-diff-del-fg">Not a Notion link</span>}
        </Row>
      )}
      {connected && !database && (
        <Row label="Create in a Notion page" description={setupHint(snapshot)}>
          <input className={field} aria-label="Notion page link" aria-invalid={parentPageId === null}
            value={page} disabled={!!busy} onChange={event => setPage(event.currentTarget.value)} />
          <SecondaryButton disabled={!!busy || !parentPageId || !ready} onClick={create}>
            {busy === "create" ? "Creating…" : "Create"}
          </SecondaryButton>
          {parentPageId === null && <span role="alert" className="text-xs text-diff-del-fg">Not a Notion link</span>}
        </Row>
      )}
      {summary && <p role="status" className="px-4 py-3 text-xs break-words text-content/65">{summary}</p>}
      {error && <p role="alert" className="px-4 py-3 text-xs break-words text-diff-del-fg">{error}</p>}
    </Group>
  );
}
