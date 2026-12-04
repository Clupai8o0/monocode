import { invoke } from "@tauri-apps/api/core";
import { runSmokeScript, SMOKE_SEEDED_KEY } from "./runner";

export async function startSmokeDriverIfEnabled(): Promise<void> {
  let config: {
    script: unknown;
    outDir: string;
    launchedAtMs: number;
  } | null;

  try {
    config = await invoke<typeof config>("smoke_config");
  } catch (error) {
    console.warn("smoke_config unavailable", error);
    return;
  }

  if (config == null) {
    return;
  }

  await runSmokeScript(config, {
    invoke: (command, args) => (args ? invoke(command, args) : invoke(command)),
    // Epoch ms with sub-ms precision, for the 50 ms speed budgets.
    now: () => performance.timeOrigin + performance.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    reload: () => location.reload(),
    sessionStorage,
    localStorage,
    hasSeeded: () => sessionStorage.getItem(SMOKE_SEEDED_KEY) === "1",
    markSeeded: () => sessionStorage.setItem(SMOKE_SEEDED_KEY, "1"),
    uiReadyAt: () => waitForUiReady(60_000),
    pageText: () => document.body.innerText,
    saveForQuit: async () => {
      const { handleQuitRequested } = await import(
        "../../app/model/appLifecycle"
      );
      return handleQuitRequested();
    },
  });
}
/** Waits for the mark `main.tsx` sets when the boot splash is removed. */
async function waitForUiReady(timeoutMs: number): Promise<number | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [entry] = performance.getEntriesByName("monocode:ui-ready");
    if (entry) return performance.timeOrigin + entry.startTime;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}
