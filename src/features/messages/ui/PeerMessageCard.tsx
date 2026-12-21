import { openSessionRef } from "../../sessions/model/sessionRefs";
import type { PeerCard } from "../model/peerMessage";

export function PeerMessageCard({ card }: { card: PeerCard })
{
  const { fromSessionId, name, at, body } = card;
  return (
    <div
      data-peer-message-card
      data-from-session-id={fromSessionId}
      className="rounded-lg border border-content/10 bg-content/[0.03] px-3 py-2.5 font-sans text-[12.5px]"
    >
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="shrink-0 text-[11px] font-medium text-content/45">Message from</span>
        {fromSessionId ? (
          <button
            type="button"
            onClick={() => openSessionRef(fromSessionId)}
            className="min-w-0 truncate rounded font-medium text-content hover:underline focus-visible:outline-accent"
          >
            {name}
          </button>
        ) : (
          <span className="min-w-0 truncate font-medium text-content">{name}</span>
        )}
        <time className="ml-auto shrink-0 text-[11px] tabular-nums text-content/55">
          {new Date(at).toTimeString().slice(0, 5)}
        </time>
      </div>
      <p className="mt-1.5 whitespace-pre-wrap break-words leading-relaxed text-content/75">{body}</p>
    </div>
  );
}
