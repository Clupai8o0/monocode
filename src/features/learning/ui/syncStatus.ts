import type { NotionCache } from "../model/types";

export function timeAgo(at: number)
{
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  if (minutes < 1440) {
    return `${Math.floor(minutes / 60)} hr ago`;
  }
  const days = Math.floor(minutes / 1440);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

// A previous database's rows can still be cached while the new one loads.
export function matchesDatabase(cache: NotionCache, database: string)
{
  const normalize = (id: string) => id.replace(/-/g, "").toLowerCase();
  return !!database && normalize(cache.databaseId) === normalize(database);
}
