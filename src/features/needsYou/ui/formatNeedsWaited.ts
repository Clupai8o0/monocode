/** Short relative wait label for needs-you rows: `now`, `4m`, `2h`, `3d`. */
export function formatNeedsWaited(now: number, since: number): string {
  const ms = Math.max(0, now - since);
  if (ms < 60_000) return "now";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}