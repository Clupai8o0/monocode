// @vitest-environment happy-dom
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import scenario from "../../../tests/smoke/account-health.json";
import { SettingsNav } from "../../app/shell/SettingsRail";
import { AccountHealthNotice } from "../../features/accountHealth/ui/AccountHealthNotice";
import { HealthSignInProvider } from "../../features/accountHealth/ui/HealthActions";
import { startHealthLoop } from "../../features/accountHealth/model/healthReminder";
import { NeedsLedger } from "../../features/needsYou/model/needsYou";
import { NeedsSmokeLedger } from "../../features/needsYou/ui/NeedsSmokeLedger";
import { primeAccountCandidates } from "../../features/providers/model/autoAccount";
import type { SettingsSectionId } from "../../features/settings/model/settings";
import { SettingsView } from "../../features/settings/ui/SettingsView";
import { applySmokeSeed } from "./runner";
import { runSmokeStep } from "./steps";
import { parseSmokeScript } from "./validate";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined), convertFileSrc: (path: string) => path,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ isMaximized: async () => false, onResized: async () => () => {} }),
}));

function TestWindow() {
  const [section, select] = useState<SettingsSectionId>();
  const close = () => select(undefined);
  return (
    <>
      <AccountHealthNotice onOpenSettings={vi.fn()} />
      <NeedsSmokeLedger ledger={new NeedsLedger()} version={0} />
      {section ? (
        <>
          <SettingsNav section={section} onSelect={select} onClose={close} />
          <SettingsView
            section={section} onSelectSection={select} cwd="/repo" sessions={[]}
            onClose={close} onReload={vi.fn()} onOpenSession={vi.fn()} onArchiveSession={vi.fn()}
            onDeleteSession={vi.fn()} onOpenWhatsNew={vi.fn()}
          />
        </>
      ) : <button aria-label="Settings (⌘,)" onClick={() => select("general")} />}
    </>
  );
}

it("runs the account-health scenario against the notice, banner ledger and Providers page", async () => {
  const script = parseSmokeScript(scenario);
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const ctx = {
    launchedAtMs: Date.now(), now: Date.now, invoke: vi.fn(),
    sleep: async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); },
  };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 100, height: 20 } as DOMRect);
  applySmokeSeed(script, { localStorage, sessionStorage, markSeeded: vi.fn(), reload: vi.fn() });
  await primeAccountCandidates();
  const stop = startHealthLoop();
  try {
    flushSync(() => root.render(<HealthSignInProvider><TestWindow /></HealthSignInProvider>));
    await ctx.sleep(300);
    for (const [index, step] of script.steps.entries()) {
      // Only a live WebView can take native snapshots.
      if (step.do === "snapshot") continue;
      const result = await runSmokeStep(step, ctx);
      expect(result.ok, `step ${index} ${step.do}: ${result.error}`).toBe(true);
      if (step.do === "measure") expect(result.ms).toBeLessThan(step.timeout!);
    }
  } finally {
    stop();
    root.unmount();
    container.remove();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
