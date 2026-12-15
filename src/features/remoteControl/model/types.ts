/** Slot 13 contract: a Claude session's Remote Control state. */
export type RemoteControlState =
  /** Off, or never asked. */
  | { status: "off" }
  /** Wanted, but this session's Claude isn't running; it starts with it. */
  | { status: "waiting" }
  | { status: "starting" }
  /** Turning off; still reachable until Claude confirms. */
  | { status: "stopping"; url?: string }
  /** `error`: a request to turn it off failed. */
  | { status: "on"; url?: string; error?: string }
  | { status: "failed"; error: string };
