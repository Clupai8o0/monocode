import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { USAGE_CHIP_CLASSES, type UsageChipVariant } from "../../../app/shell/UsageProviderChip";
import { MessageMultiple } from "../../../shared/ui/icons";
import { Popover, type PopoverDismissReason } from "../../../shared/ui/Popover";
import { useOperatorPolicy } from "../../agent-app/hooks/useOperatorPolicy";
import { useClientCheck } from "../hooks/useClientCheck";
import { useFeature } from "../../switches/model/featureSwitches";
import { useMessageLog } from "../hooks/useMessageLog";
import {
  markMessagesSeen, messagesSeenAt, subscribeMessageLog, unseenCount, visibleMessages, type MessageEntry,
} from "../model/messageLog";
import { nameParties, type KnownSession } from "../model/messageParties";
import type { SendCandidate } from "../model/sendToAll";
import { MessagesPanel } from "./MessagesPanel";

export type MessagesChipProps = {
  variant?: UsageChipVariant;
  project: string | undefined;
  sendToAll: {
    candidates(): SendCandidate[];
    /** `from` is the project the send started in, fixed for the whole batch. */
    submit(id: string, text: string, requestId: string, from?: string): Promise<boolean>;
  };
  /** Every chat this window knows, open ones first. A new function means the saved ones changed. */
  sessions?(): readonly KnownSession[];
};

export function MessagesChip(props: MessagesChipProps)
{
  return useFeature("messages") ? <EnabledChip {...props} /> : null;
}

// Marking a page seen should only re-render the count, not every row.
function Unseen({ entries }: { entries: readonly MessageEntry[] })
{
  const seen = useSyncExternalStore(subscribeMessageLog, messagesSeenAt, messagesSeenAt);
  const count = useMemo(() => unseenCount(entries, seen), [entries, seen]);
  return count > 0 ? <span data-messages-unseen className="text-amber-400">{count}</span> : null;
}

function EnabledChip({ variant = "footer", project, sendToAll, sessions }: MessagesChipProps)
{
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { error } = useOperatorPolicy();
  const stored = useMessageLog();
  // Read again on open, so new titles and chats show. Naming comes before the client
  // check: a receiver known only by name may turn out to be in a client project.
  const log = useMemo(() => nameParties(stored, sessions?.() ?? []), [stored, open, project, sessions]);
  // Every folder the feed could show, checked at its real location (Send to all checks its own).
  const paths = useMemo(() => [project, ...log.flatMap(({ from, to }) => [from, to].flatMap(({ cwd, maybe = [] }) => [cwd, ...maybe]))]
    .filter((path): path is string => !!path), [log, project]);
  // A custom client folder could be anywhere. Wait for policy before showing names or counts.
  const isClient = useClientCheck(paths);
  const entries = useMemo(() => isClient ? visibleMessages(log, project, isClient) : [], [log, project, isClient]);
  const showingMessages = open && !!isClient;
  useEffect(() => {
    if (showingMessages) {
      markMessagesSeen();
    }
  }, [showingMessages]);

  const dismiss = (reason: PopoverDismissReason) => {
    setOpen(false);
    if (reason === "escape") {
      requestAnimationFrame(() => trigger.current?.focus());
    }
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-messages-button=""
        className={USAGE_CHIP_CLASSES[variant]}
        aria-label="Messages"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Messages"
        onClick={() => setOpen(!open)}
      >
        <MessageMultiple className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
        <span>Messages</span>
        <Unseen entries={entries} />
      </button>
      {open ? (
        <Popover
          anchor={trigger}
          side="top"
          align="end"
          gap={7}
          width={460}
          maxHeight={520}
          autoFocus
          onDismiss={dismiss}
          role="dialog"
          aria-label="Messages"
          tabIndex={-1}
          className="overflow-y-auto p-3 font-sans text-[11px] text-content"
        >
          {isClient ? (
            <MessagesPanel
              key={project}
              project={project}
              sendToAll={sendToAll}
              entries={entries}
              isClient={isClient}
              onClose={() => setOpen(false)}
            />
          ) : (
            <p className="text-content/55">{error ? "Could not load project settings." : "Loading messages…"}</p>
          )}
        </Popover>
      ) : null}
    </>
  );
}
