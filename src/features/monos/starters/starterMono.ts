import {
  createMono,
  findMono,
  removeMono,
  updateMono,
} from "../model/mono";
import { STARTER_MONOS } from "./allStarterMonos";

/**
 * A Mono the app makes once, with its own name, look and standing instructions.
 * It starts with no projects. Deleting it keeps it deleted.
 */
export type StarterMono = {
  /** localStorage key that remembers its id. */
  key: string;
  /** Key from the earlier fork profile, checked first so imports are not doubled. */
  legacyKey?: string;
  name: string;
  /** One line under its name on the rail. */
  job: string;
  mascot: string;
  color: string;
  soul: string;
};

let lockTail: Promise<unknown> = Promise.resolve();

/** Share the roster lock across windows. Ordinary chats require that guarantee. */
export function withMonoConfigurationLock<T>(
  work: () => T | PromiseLike<T>,
  { requireShared = false } = {},
): Promise<T> {
  const unavailable = new Error(
    "This window cannot coordinate Mono setup with other windows. Use Mono settings instead.",
  );
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    let entered = false;
    return navigator.locks
      .request("monocode:mono-configuration", async () => {
        entered = true;
        return await work();
      })
      .catch((error) => {
        throw entered ? error : unavailable;
      });
  }
  if (requireShared) return Promise.reject(unavailable);
  // Retain the in-window queue for starter seeding on older webviews.
  const run = lockTail.then<T, T>(work, work);
  lockTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function loadKey(key: string): string | null | undefined {
  let item: string | null;
  try {
    item = localStorage.getItem(key);
  } catch {
    // Unreadable storage: never make a second copy.
    return null;
  }
  if (item === null) return undefined;
  try {
    const raw = JSON.parse(item) as unknown;
    if (!raw || typeof raw !== "object") return undefined;
    const { id } = raw as Record<string, unknown>;
    return typeof id === "string" ? id : undefined;
  } catch {
    // Corrupt storage value: never make a second copy.
    return null;
  }
}

function loadId(
  spec: Pick<StarterMono, "key" | "legacyKey">,
): string | null | undefined {
  if (spec.legacyKey) {
    const legacy = loadKey(spec.legacyKey);
    if (legacy !== undefined) return legacy;
  }
  return loadKey(spec.key);
}

/** Its id while it exists; undefined before it is made or once deleted. */
export function starterMonoId(
  spec: Pick<StarterMono, "key" | "legacyKey">,
): string | undefined {
  const id = loadId(spec);
  return id && findMono(id) ? id : undefined;
}

/** Makes the Mono once. Returns its id, or undefined once the user deleted it. */
export function ensureStarterMono(spec: StarterMono): string | undefined {
  const known = loadId(spec);
  if (known === null) return undefined;
  if (known !== undefined) {
    try {
      if (localStorage.getItem(spec.key) === null) {
        localStorage.setItem(spec.key, JSON.stringify({ id: known }));
      }
    } catch {
      // The legacy key still remembers it on later launches.
    }
    return findMono(known) ? known : undefined;
  }
  const mono = createMono([]);
  // Configured before it is marked, so no load sees it without its instructions.
  updateMono(mono.id, (current) => ({
    ...current,
    name: spec.name,
    job: spec.job,
    mascot: spec.mascot,
    color: spec.color,
    // Seeds SOUL.md the first time its files load (see monoFiles.ts).
    instructions: spec.soul,
  }));
  let saved = false;
  try {
    localStorage.setItem(spec.key, JSON.stringify({ id: mono.id }));
    saved = true;
  } catch {
    // Without its state the next launch would make a second one.
  }
  if (findMono(mono.id)?.instructions !== spec.soul || !saved) {
    removeMono(mono.id);
    return undefined;
  }
  return mono.id;
}

/** At launch: serialized so concurrent calls never make two copies. */
export function seedStarterMonos(
  specs: readonly StarterMono[] = STARTER_MONOS,
): Promise<void> {
  return withMonoConfigurationLock(() => {
    for (const spec of specs) ensureStarterMono(spec);
  }).catch(() => undefined);
}
