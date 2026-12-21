import { useSyncExternalStore } from "react";
import { messageLog, subscribeMessageLog, type MessageEntry } from "../model/messageLog";

export function useMessageLog(): readonly MessageEntry[]
{
  return useSyncExternalStore(subscribeMessageLog, messageLog, messageLog);
}
