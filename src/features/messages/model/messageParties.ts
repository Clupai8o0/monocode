import type { HarnessId } from "../../sessions/model/session";
import { HARNESS_LABEL, sessionDisplayTitle } from "../../sessions/model/session";
import type { MessageEntry, MessageParty } from "./messageLog";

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

/**
 * Fills in each side's chat title, project and provider. A message sent by name
 * is matched to the one chat with that title; two with the same title match neither.
 * `sessions` may repeat an id: the first one wins, so pass open chats before saved ones.
 */
export function nameParties(entries: readonly MessageEntry[], sessions: readonly KnownSession[]): NamedEntry[]
{
  const byId = new Map<string, KnownSession>();
  const byTitle = new Map<string, KnownSession | null>();
  for (const session of sessions) {
    if (byId.has(session.id)) {
      continue;
    }
    byId.set(session.id, session);
    const title = sessionDisplayTitle(session.title, session.harness);
    byTitle.set(title, byTitle.has(title) ? null : session);
  }

  const resolve = (party: MessageParty, kind: MessageEntry["kind"]): NamedParty => {
    // An address like uds:/tmp/cc-socks/123.sock means nothing to a reader.
    const address = !!party.name && /^[a-z]+:\//.test(party.name);
    const stored = party.name && !address ? fromTitle(party.name) : undefined;
    // Agents may add the session's " [ref]" to its name.
    const title = stored?.name.replace(/ \[[^\]]+\]$/, "");
    const known = party.sessionId ? byId.get(party.sessionId) : title ? byTitle.get(title) ?? undefined : undefined;
    return {
      sessionId: party.sessionId ?? known?.id,
      cwd: party.cwd ?? known?.cwd,
      name: known ? sessionDisplayTitle(known.title, known.harness) : stored?.name,
      // Only Claude sessions message each other directly.
      harness: known?.harness ?? stored?.harness ?? (kind === "peer" ? "claude" : undefined),
    };
  };

  return entries.map((entry) => ({
    ...entry,
    from: entry.kind === "all" ? entry.from : resolve(entry.from, entry.kind),
    to: resolve(entry.to, entry.kind),
  }));
}
