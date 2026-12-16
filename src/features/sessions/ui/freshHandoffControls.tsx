import type { ReactNode } from "react";
import { handoffOffer, type HandoffOffer } from "../model/freshHandoff";
import type { Session } from "../model/session";
import { HandedOffNotice } from "./HandedOffNotice";
import { HandoffOfferBar } from "./HandoffOfferBar";

/** Slot 6: what a pane needs to offer, start and follow a handoff. */
export type FreshHandoffControls = {
  contextMark: number;
  /** The session whose handoff is being prepared, if any. */
  preparingId: string | null;
  /** "Pro · cx": where the work would go, when it is known. */
  targetFor: (session: Session, offer: HandoffOffer) => string | undefined;
  /** Slot 11b: the harness title a limited chat would continue in, if not its own. */
  elsewhereFor?: (session: Session, offer: HandoffOffer) => string | undefined;
  onHandOff: (sessionId: string) => void;
  onDismiss: (sessionId: string) => void;
  onOpen: (sessionId: string) => void;
};

/** Props for UsageLimitNotice's Hand off button, when the chat can hand off. */
export function limitHandOffProps(
  session: Session,
  controls: FreshHandoffControls | undefined,
):
  | {
      onHandOff: () => void;
      handOffTarget?: string;
      handOffPreparing: boolean;
      handOffContinueIn?: string;
    }
  | undefined {
  if (!controls) return undefined;
  const offer = handoffOffer(session, controls.contextMark);
  if (offer?.reason !== "limit") return undefined;
  return {
    onHandOff: () => controls.onHandOff(session.id),
    handOffTarget: controls.targetFor(session, offer),
    handOffPreparing: controls.preparingId === session.id,
    handOffContinueIn: controls.elsewhereFor?.(session, offer),
  };
}

/** The composer-top strips: where the work went or came from, and the long-thread offer. */
export function freshHandoffStrips(
  session: Session,
  controls: FreshHandoffControls | undefined,
): ReactNode {
  if (!controls) return null;
  if (session.handedOffTo) {
    return (
      <>
        {[session.handedOffTo, ...(session.handedOffEarlier ?? [])].map(
          (link) => (
            <HandedOffNotice
              key={link.sessionId}
              link={link}
              direction="to"
              onOpen={() => controls.onOpen(link.sessionId)}
            />
          ),
        )}
      </>
    );
  }
  const offer = handoffOffer(session, controls.contextMark);
  if (offer?.reason === "long") {
    return (
      <HandoffOfferBar
        offer={offer}
        target={controls.targetFor(session, offer)}
        preparing={controls.preparingId === session.id}
        onHandOff={() => controls.onHandOff(session.id)}
        onDismiss={() => controls.onDismiss(session.id)}
      />
    );
  }
  // The "continues from" link only matters until the fresh chat has moved on.
  if (
    session.handedOffFrom &&
    session.blocks.filter((block) => block.role === "user").length <= 1
  ) {
    const from = session.handedOffFrom.sessionId;
    return (
      <HandedOffNotice
        link={session.handedOffFrom}
        direction="from"
        onOpen={() => controls.onOpen(from)}
      />
    );
  }
  return null;
}
