let shown: ReadonlySet<string> = new Set();

/**
 * The chats in the panes on screen in this window. Returns a call that clears
 * them, unless a newer set has taken their place.
 */
export function publishShownChats(ids: readonly string[]): () => void {
  const mine = new Set(ids);
  shown = mine;
  return () => {
    if (shown === mine) {
      shown = new Set();
    }
  };
}

/** True while the chat is in a pane the person can see. */
export function shownNow(id: string): boolean {
  return shown.has(id);
}
