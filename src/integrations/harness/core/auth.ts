import { getCurrentWindow } from "@tauri-apps/api/window";
import { homeDir } from "../../../platform/tauri/fs";
import { supportsAccountProfiles } from "../../../features/providers/model/providerAccounts";
import { HARNESS_TITLE, type HarnessId } from "../../../features/sessions/model/session";
import * as child from "./child";
import { harnessLoginArgs } from "./authSupport";

export {
  harnessLoginArgs,
  isHarnessAuthError,
  latestTurnNeedsHarnessLogin,
  supportsHarnessLogin,
} from "./authSupport";

const LOGIN_TIMEOUT_MS = 10 * 60_000;
/** Long enough for a cold browser to show its window, so another click does
 * not stop the sign-in whose page is just about to appear. */
export const LOGIN_OPENING_MS = 5_000;
const LOGIN_CHILD_PREFIX = "monocode-provider-login-";

function loginChildId(harness: HarnessId, accountId?: string): string {
  let windowLabel = "main";
  try {
    windowLabel = getCurrentWindow().label || windowLabel;
  } catch {
    // Keep the login helper usable in browser previews and isolated tests.
  }
  const safeWindowLabel = windowLabel.replace(/[^a-zA-Z0-9_-]/g, "-");
  const legacyId = `${LOGIN_CHILD_PREFIX}${safeWindowLabel}-${harness}`;
  if (!accountId || accountId === "default") return legacyId;
  const safeAccount = accountId.replace(/[^a-zA-Z0-9_-]/g, "-");
  return `${legacyId}-${safeAccount}`;
}

const LOGIN_RESOLVERS: Partial<
  Record<HarnessId, () => Promise<{ path: string }>>
> = {
  // Resolve through the module at click time. Some isolated harness tests mock
  // only their own binary resolver, and merely rendering a transcript must not
  // require every other CLI resolver to exist in that mock.
  claude: () => child.resolveClaudeBinary(),
  codex: () => child.resolveCodexBinary(),
  cursor: () => child.resolveCursorBinary(),
  grok: () => child.resolveGrokBinary(),
  fx: () => child.resolveFxBinary(),
  devin: () => child.resolveDevinBinary(),
};

const inflight = new Map<string, Promise<void>>();
const reopeners = new Map<string, () => Promise<void>>();

function loginKey(harness: HarnessId, accountId?: string): string {
  return `${harness}:${accountId ?? "default"}`;
}

/**
 * Launch the provider's own login flow. The child owns browser opening and
 * credential storage; MonoCode only supervises its exit status. Duplicate
 * clicks share one run so two OAuth flows cannot race each other.
 */
export function loginHarness(
  harness: HarnessId,
  accountId?: string,
): Promise<void> {
  const key = loginKey(harness, accountId);
  const current = inflight.get(key);
  if (current) return current;

  const run = runHarnessLogin(harness, accountId).finally(() => {
    if (inflight.get(key) === run) inflight.delete(key);
  });
  inflight.set(key, run);
  return run;
}

/**
 * Start the waiting sign-in again so the provider opens its page once more,
 * for when the browser quit or lost the tab. Everyone awaiting `loginHarness`
 * keeps the same promise. False when no sign-in is waiting, so nothing opens;
 * one that only just started is left alone.
 */
export async function reopenHarnessLogin(
  harness: HarnessId,
  accountId?: string,
): Promise<boolean> {
  const reopen = reopeners.get(loginKey(harness, accountId));
  if (!reopen) return false;
  await reopen();
  return true;
}

async function runHarnessLogin(
  harness: HarnessId,
  accountId?: string,
): Promise<void> {
  const args = harnessLoginArgs(harness);
  const resolve = LOGIN_RESOLVERS[harness];
  if (!args || !resolve) {
    throw new Error(
      `${HARNESS_TITLE[harness]} does not offer a single browser sign-in flow.`,
    );
  }

  const [{ path }, cwd] = await Promise.all([resolve(), homeDir()]);
  const childId = loginChildId(harness, accountId);
  await child.killChild(childId).catch(() => undefined);

  const key = loginKey(harness, accountId);
  const account =
    accountId && accountId !== "default" && supportsAccountProfiles(harness)
      ? { provider: harness, id: accountId }
      : undefined;

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    // True while an attempt is being stopped, by a reopen or by the timeout.
    let stopping = false;
    let lastError = "";
    let startedAt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let spawned: Promise<void> = Promise.resolve();

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reopeners.delete(key);
      child.unwatchChild(childId);
      if (error) reject(error);
      else resolve();
    };

    const start = () => {
      lastError = "";
      startedAt = Date.now();
      child.watchChild(
        childId,
        () => undefined,
        (code) => {
          if (code === 0) {
            finish();
            return;
          }
          const detail = safeLoginDetail(lastError);
          finish(
            new Error(
              detail ||
                `${HARNESS_TITLE[harness]} sign-in exited${code == null ? " unexpectedly" : ` with code ${code}`}.`,
            ),
          );
        },
        (line) => {
          if (line.trim()) lastError = line.trim();
        },
      );

      timer = setTimeout(() => {
        stopping = true;
        // Keep the run in `inflight` until the old child is gone. Otherwise a
        // quick retry can be spawned under the same id and then killed by this
        // timeout's late cleanup.
        void child
          .killChild(childId)
          .catch(() => undefined)
          .finally(() => {
            finish(
              new Error(
                `${HARNESS_TITLE[harness]} sign-in timed out. Please try again.`,
              ),
            );
          });
      }, LOGIN_TIMEOUT_MS);

      spawned = child
        .spawnChild(childId, path, [...args], cwd, account, harness)
        .catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          finish(
            new Error(
              `Could not start ${HARNESS_TITLE[harness]} sign-in: ${message}`,
            ),
          );
        });
    };

    reopeners.set(key, async () => {
      if (settled || stopping) return;
      if (Date.now() - startedAt < LOGIN_OPENING_MS) return;
      stopping = true;
      if (timer) clearTimeout(timer);
      // A kill sent before the spawn lands would miss the child.
      await spawned;
      if (settled) return;
      let stopped = false;
      // Wait until the old login is gone: it may still hold the port its page
      // answers to. Its exit code is no proof of a sign-in, since a CLI may
      // exit 0 when told to stop.
      await child
        .stopAndWaitForChildExit(childId, async () => {
          await child.killChild(childId);
          stopped = true;
        })
        .catch(() => undefined);
      if (!stopped) {
        finish(
          new Error(
            `Could not restart ${HARNESS_TITLE[harness]} sign-in. Please try again.`,
          ),
        );
        return;
      }
      stopping = false;
      start();
    });

    start();
  });
}

function safeLoginDetail(value: string): string {
  const text = value
    .replace(/https?:\/\/\S+/gi, "sign-in link")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 240 ? `${text.slice(0, 237)}…` : text;
}

/** Test seam. */
export function resetHarnessLoginState(): void {
  inflight.clear();
  reopeners.clear();
}
