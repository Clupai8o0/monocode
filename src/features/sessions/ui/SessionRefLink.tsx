import { useSyncExternalStore, type ComponentProps } from "react";
import {
  lookupSessionRef,
  lookupSessionRefTitle,
  openSessionRef,
  subscribeSessionRefs,
} from "../model/sessionRefs";

const NOOP_SUBSCRIBE = () => () => undefined;

type MarkdownSpanProps = ComponentProps<"span"> & {
  node?: unknown;
  "data-session-ref"?: string;
};

export function MarkdownSpan({
  node: _node,
  "data-session-ref": refWord,
  children,
  ...props
}: MarkdownSpanProps) {
  const sessionId = useSyncExternalStore(
    refWord ? subscribeSessionRefs : NOOP_SUBSCRIBE,
    () => (refWord ? lookupSessionRef(refWord) : undefined),
    () => (refWord ? lookupSessionRef(refWord) : undefined),
  );

  if (!refWord) {
    return <span {...props}>{children}</span>;
  }

  if (!sessionId) {
    return <>{children}</>;
  }

  const label = lookupSessionRefTitle(sessionId) ?? refWord;

  return (
    <button
      type="button"
      data-session-ref={refWord}
      title={`Open session ${label}`}
      className="inline cursor-pointer rounded-xs bg-transparent p-0 text-left text-sky-400/90 hover:text-sky-300 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
      onClick={(event) => {
        event.stopPropagation();
        openSessionRef(sessionId);
      }}
    >
      {children}
    </button>
  );
}
