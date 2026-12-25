import type { HarnessId } from "../../sessions/model/session";
import { HARNESS_LABEL, sessionDisplayTitle } from "../../sessions/model/session";
import { isAddress, type MessageEntry, type MessageParty } from "./messageLog";

/** What the feed needs to know about a chat, open or saved. */
export type KnownSession = { id: string; title: string; cwd: string; harness: HarnessId };
export type NamedParty = MessageParty & { harness?: HarnessId };
export type NamedEntry = Omit<MessageEntry, "from" | "to"> & { from: NamedParty; to: NamedParty };

const labels = Object.entries(HARNESS_LABEL) as [HarnessId, string][];

/** Stored titles start with their provider ("claude · Fix login"). */
function fromTitle(name: string): { name: string; harness?: HarnessId }
{
  const match = labels.find(([, label]) => name.startsWith(`${label} · `));
  return match ? { name: sessionDisplayTitle(name, match[0]), harness: match[0] } : { name };
}

type Titles = ReadonlyMap<string, readonly KnownSession[]>;

/** Chats by title. `sessions` may repeat an id: the first one wins. */
function byTitle(sessions: Iterable<KnownSession>): Titles
{
  const ids = new Set<string>();
  const titles = new Map<string, KnownSession[]>();
  for (const session of sessions) {
    if (ids.has(session.id)) {
      continue;
    }
    ids.add(session.id);
    const title = sessionDisplayTitle(session.title, session.harness);
    const same = titles.get(title);
    if (same) {
      same.push(session);
    } else {
      titles.set(title, [session]);
    }
  }
  return titles;
}

/** Chats `name` can mean, leaving out the one at the other end of the message. */
function named(titles: Titles, name: string, kind: MessageEntry["kind"], otherEnd?: string): readonly KnownSession[]
{
  // Only Claude sessions message each other directly.
  const find = (title: string) =>
    (titles.get(title) ?? []).filter(({ id, harness }) => id !== otherEnd && (kind !== "peer" || harness === "claude"));
  const exact = find(name);
  // Agents may add the session's " [ref]" to its name.
  return exact.length ? exact : find(name.replace(/ \[[0-9a-f]+\]$/, ""));
}

/** The open chat a direct message to `name` went to, or the projects it could be in when several fit. */
export function peerReceiver(open: readonly KnownSession[], name: string, senderId?: string): MessageParty
{
  const found = named(byTitle(open), fromTitle(name).name, "peer", senderId);
  return found.length > 1 ? { maybe: found.map(({ cwd }) => cwd) }
    : found.length ? { sessionId: found[0].id, cwd: found[0].cwd } : {};
}

/**
 * Fills in each side's chat title, project and provider. A message sent by name
 * is matched to the one chat with that title. When several share it none is
 * picked, but their projects are kept so the client check can see them.
 * Pass open chats before saved ones.
 */
export function nameParties(entries: readonly MessageEntry[], sessions: readonly KnownSession[]): NamedEntry[]
{
  const byId = new Map<string, KnownSession>();
  for (const session of sessions) {
    if (!byId.has(session.id)) {
      byId.set(session.id, session);
    }
  }
  const titles = byTitle(byId.values());

  const resolve = (party: MessageParty, kind: MessageEntry["kind"], otherEnd?: string): NamedParty => {
    // An address like uds:/tmp/cc-socks/123.sock means nothing to a reader.
    const stored = party.name && !isAddress(party.name) ? fromTitle(party.name) : undefined;
    // Several chats fitted when it was sent: one of them missing now doesn't settle which it was.
    const found = !party.sessionId && !party.maybe && stored 
      ? named(titles, stored.name, kind, otherEnd) : [];
    const known = party.sessionId ? byId.get(party.sessionId) : found.length === 1 ? found[0] : undefined;
    return {
      sessionId: party.sessionId ?? known?.id,
      cwd: party.cwd ?? known?.cwd,
      name: known ? sessionDisplayTitle(known.title, known.harness) : stored?.name,
      harness: known?.harness ?? stored?.harness ?? (kind === "peer" ? "claude" : undefined),
      ...(party.maybe ? { maybe: party.maybe } : found.length > 1 ? { maybe: found.map(({ cwd }) => cwd) } : {}),
    };
  };

  return entries.map((entry) => ({
    ...entry,
    from: entry.kind === "all" ? entry.from : resolve(entry.from, entry.kind, entry.to.sessionId),
    to: resolve(entry.to, entry.kind, entry.from.sessionId),
  }));
}
