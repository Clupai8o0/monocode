// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { SettingsView } from "./SettingsView";
import { rememberNotificationProjects } from "../../notifications/model/notificationProjects";
import {
  SETTINGS_INDEX,
  CLASSIC_LAYOUT_HIDDEN_SETTINGS,
  INSET_LAYOUT_HIDDEN_SETTINGS,
  SETTINGS_SECTIONS,
  SOLID_HIDDEN_SETTINGS,
  loadFormatOnSave,
  loadNotesPreference,
  saveFormatOnSave,
  searchSettings,
  type SettingsSectionId,
} from "../model/settings";
import { loadInsetLayout, loadSidebarDensity } from "../model/appearance";
import { PREFERENCES_APPLIED } from "../../sync/model/settings";
import {
  providerAccounts,
  saveProviderAccount,
} from "../../providers/model/providerAccounts";
import {
  clearCachedRateLimits,
  setCachedRateLimits,
} from "../../providers/model/rateLimitsCache";
import { loadProjectProviderSettings } from "../../sessions/model/projectProviders";
import { loadOperatorPolicy } from "../../agent-app/data/operatorPolicyStore";
import {
  clearFeatureSwitchTestOverride,
  forceAllFeaturesOn,
  readStoredOverrides,
} from "../../switches/model/featureSwitches";
import { handoffContextMark } from "../../sessions/model/freshHandoff";
import { resumeAtResetDefault } from "../../sessions/model/usageLimit";
import {
  HARNESSES,
  HARNESS_TITLE,
} from "../../sessions/model/session";
import { saveMaskEmails, saveShowRemainingUsage } from "../model/displayPrefs";
import {
  createMono,
  findMono,
  monoLook,
  updateMono,
} from "../../monos/model/mono";

vi.mock("../../../integrations/harness/providers/opencode/opencodeProviders", async (original) => ({
  ...(await original<object>()),
  // The Providers page lists what an installed OpenCode says.
  OpenCodeProviders: {
    open: async () => ({
      list: async () => [],
      endpoints: async () => [],
      close: async () => undefined,
    }),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined),
  convertFileSrc: (path: string) => path,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(async () => true) }));
vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: (id: string) => id === "claude" || id === "cursor",
  hasProbedHarnessAvailability: () => true,
  getHarnessAvailabilitySnapshot: () => 0,
  subscribeHarnessAvailability: () => () => {},
  probeHarnessAvailability: async () => {},
  harnessUnavailableHint: () => "",
}));

let container: HTMLDivElement;
let root: Root;
let onSelectSection: ReturnType<typeof vi.fn>;

function mockLocalStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
    clear: () => data.clear(),
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  });
}

async function render(
  section: SettingsSectionId,
  options: Partial<ComponentProps<typeof SettingsView>> = {},
) {
  await act(async () =>
    root.render(
      createElement(SettingsView, {
        section,
        cwd: "/repo",
        sessions: [],
        onClose: vi.fn(),
        onReload: vi.fn(),
        onSelectSection,
        onOpenSession: vi.fn(),
        onArchiveSession: vi.fn(),
        onDeleteSession: vi.fn(),
        onOpenWhatsNew: vi.fn(),
        ...options,
      }),
    ),
  );
}

function renderedSettingIds(): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>("[data-setting-id]"),
    (node) => node.dataset.settingId!,
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockLocalStorage();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onSelectSection = vi.fn();
  vi.mocked(invoke).mockReset().mockImplementation(async command => {
    if (command === "cloud_status") {
      return { hasHetznerToken: false, hasClaudeToken: false, servers: [], unknown: [] };
    }
    if (command === "mobile_status") {
      return {
        enabled: false, listening: false, name: "Desktop", fingerprint: null,
        openRouter: true, remoteAddress: "", routerStatus: "Off", addresses: [], devices: [],
      };
    }
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  clearCachedRateLimits();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("settings pages", () => {
  it("places the chat memory limit after idle agents and remembers Never", async () => {
    await render("providers");
    const label = "Stop a chat that uses too much memory";
    expect(searchSettings(label)[0]).toMatchObject({ section: "providers", settingId: "chat-memory-limit" });
    const row = container.querySelector('[data-setting-id="idle-agents"]')!.nextElementSibling!;
    expect(row.getAttribute("data-setting-id")).toBe("chat-memory-limit");
    expect(row.textContent).toContain("Clupiler stops the chat and keeps it. Your next message wakes it.");
    const group = row.querySelector(`[role="radiogroup"][aria-label="${label}"]`)!;
    const choices = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(choices.map((choice) => choice.textContent)).toEqual([
      "A quarter of this Mac's memory", "Half (recommended)", "Three quarters", "Never",
    ]);
    expect(choices[1].getAttribute("aria-checked")).toBe("true");
    act(() => choices[3].click());
    expect(localStorage.getItem("monocode.breakerSetting")).toBe("off");
    expect(choices[3].getAttribute("aria-checked")).toBe("true");
  });

  it("keeps the effective memory limit visible if storage refuses the change", async () => {
    await render("providers");
    const row = container.querySelector('[data-setting-id="chat-memory-limit"]')!;
    const choices = [...row.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => { throw new Error("full"); });
    act(() => choices[3].click());
    expect(choices[1].getAttribute("aria-checked")).toBe("true");
    expect(row.querySelector('[role="alert"]')?.textContent).toContain("save");
    act(() => choices[3].click());
    expect(choices[3].getAttribute("aria-checked")).toBe("true");
    expect(row.querySelector('[role="alert"]')).toBeNull();
  });

  it("finds the Setup guide in General and can show it again", async () => {
    const onShowSetup = vi.fn();
    await render("general", { onShowSetup });
    expect(searchSettings("Setup guide")[0]).toMatchObject({
      section: "general", settingId: "setup-guide",
    });
    const button = container.querySelector<HTMLButtonElement>('[data-setting-id="setup-guide"] button')!;
    expect(button.textContent).toBe("Show again");
    act(() => button.click());
    expect(onShowSetup).toHaveBeenCalledOnce();
  });

  it("keeps sync off until a paired hub is selected and enabled", async () => {
    const rest = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, args) =>
      command === "remote_machines" ? [{ id: "book", name: "Vivobook" }] : rest(command, args));
    await render("connections");
    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Sync"]')!;
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => container
      .querySelector<HTMLButtonElement>('[data-setting-id="profile-sync"] [aria-haspopup="listbox"]')!
      .click());
    const hub = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]'))
      .find(node => node.textContent?.includes("Vivobook"))!;
    await act(async () => hub.click());
    expect(toggle.disabled).toBe(false);
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain("Sync now");
    expect(container.textContent).toContain("Last synced");
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("routes the post-import reload through the app's unsaved-file guard", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "move_in_status") return { sourceFound: true, oldAppRunning: false };
      if (command === "move_in_read_local_storage") return [];
      if (command === "move_in_import") return { counts: {}, skipped: [], parked: [] };
      return undefined;
    });
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    const onReload = vi.fn();
    await render("general", { onReload });
    const button = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>("[data-move-in-panel] button")]
        .find((node) => node.textContent === label)!;
    await act(async () => button("Import").click());
    await act(async () => button("Reload to see it").click());
    expect(onReload).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it("saves each Mono's session visibility and restores it when settings reopen", async () => {
    const mono = createMono();
    const other = createMono();
    const toggle = (id: string) =>
      container.querySelector<HTMLButtonElement>(
        `[role="switch"][aria-label="Show sessions started by ${monoLook(findMono(id)!).name} in sidebar"]`,
      )!;
    await render("monos");
    // Off until turned on: a Mono's sessions stay in its overview.
    expect(toggle(mono.id).getAttribute("aria-checked")).toBe("false");
    expect(toggle(other.id).getAttribute("aria-checked")).toBe("false");
    await act(async () => toggle(mono.id).click());
    expect(toggle(mono.id).getAttribute("aria-checked")).toBe("true");
    expect(findMono(mono.id)?.showStartedSessionsInSidebar).toBe(true);
    expect(toggle(other.id).getAttribute("aria-checked")).toBe("false");
    await render("general");
    await render("monos");
    expect(toggle(mono.id).getAttribute("aria-checked")).toBe("true");
    await act(async () => updateMono(mono.id, (entry) => ({
      ...entry,
      showStartedSessionsInSidebar: false,
    })));
    expect(toggle(mono.id).getAttribute("aria-checked")).toBe("false");
  });

  it("blurs account emails by default and hides them when settings reopen", async () => {
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "provider_account_identity") {
        const { provider } = args as { provider: string };
        return { email: `${provider}@example.com`, plan: "Pro" };
      }
      return undefined;
    });
    await render("providers");

    const emails = container.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Reveal email"]',
    );
    expect(emails).toHaveLength(2);
    expect(
      [...emails].every((email) =>
        email.querySelector("span")?.className.includes("blur-[5px]"),
      ),
    ).toBe(true);
    expect(container.textContent).toContain("Pro");
    await act(async () => emails[0].click());
    expect(emails[0].getAttribute("aria-label")).toBe("Hide email");
    expect(emails[0].querySelector("span")?.className).not.toContain("blur");
    expect(emails[1].getAttribute("aria-label")).toBe("Reveal email");
    await act(async () => emails[0].click());
    expect(emails[0].getAttribute("aria-label")).toBe("Reveal email");

    await act(async () => emails[0].click());
    await render("general");
    await render("providers");
    expect(container.querySelector('[aria-label="Hide email"]')).toBeNull();
    expect(
      container.querySelectorAll('[aria-label="Reveal email"]'),
    ).toHaveLength(2);
  });

  it("saves the reset default and follows changes from another window", async () => {
    await render("providers");
    const toggle = container.querySelector<HTMLButtonElement>(
      '[aria-label="Continue limited chats at reset"]',
    )!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(async () => toggle.click());
    expect(resumeAtResetDefault()).toBe(false);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    const key = "monocode.resumeAtResetDefault.v1";
    localStorage.setItem(key, "1");
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key }));
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  it("shows used usage and plain emails until the options are turned on", async () => {
    saveMaskEmails(false);
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "provider_account_identity"
        ? { email: "user@example.com", plan: "Pro" }
        : undefined,
    );
    setCachedRateLimits("claude", "default", {
      provider: "claude",
      session: {
        usedPercent: 23,
        windowMinutes: 300,
        resetsAt: Date.now() + 3_600_000,
      },
      weekly: null,
      monthly: null,
      resetCredits: null,
      updatedAt: Date.now(),
      error: null,
      status: "ok",
    });

    await render("providers");

    const used = container.querySelector('[aria-label="5h limit used"]');
    expect(used?.getAttribute("aria-valuenow")).toBe("23");
    expect(used?.querySelector("span")?.getAttribute("style")).toBe(
      "width: 23%;",
    );
    expect(container.textContent).toContain("user@example.com");
    expect(container.querySelector('[aria-label="Reveal email"]')).toBeNull();

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Show remaining usage"]',
        )!
        .click(),
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Mask account emails"]')!
        .click(),
    );

    const remaining = container.querySelector(
      '[aria-label="5h limit remaining"]',
    );
    expect(remaining?.getAttribute("aria-valuenow")).toBe("77");
    expect(
      container.querySelectorAll('[aria-label="Reveal email"]').length,
    ).toBeGreaterThan(0);
  });

  it("shows account usage bars as remaining capacity", async () => {
    saveShowRemainingUsage(true);
    setCachedRateLimits("claude", "default", {
      provider: "claude",
      session: {
        usedPercent: 23,
        windowMinutes: 300,
        resetsAt: Date.now() + 3_600_000,
      },
      weekly: null,
      monthly: null,
      resetCredits: null,
      updatedAt: Date.now(),
      error: null,
      status: "ok",
    });

    await render("providers");

    const bar = container.querySelector('[aria-label="5h limit remaining"]');
    expect(bar?.getAttribute("aria-valuenow")).toBe("77");
    expect(bar?.querySelector("span")?.getAttribute("style")).toBe(
      "width: 77%;",
    );
    expect(bar?.parentElement?.textContent).toContain("77% left");
  });

  it("shows background effect choices above scope when artwork is available", async () => {
    localStorage.setItem(
      "monocode.chatBackgroundPath",
      "/app-data/backgrounds/chat-background.png",
    );
    await render("appearance");

    const effect = container.querySelector(
      "#new-thread-background-effect-dither",
    )!;
    const effectRow = effect.closest(".settings-row")!;
    const scopeRow = container
      .querySelector('[aria-label="Show background on"]')!
      .closest(".settings-row")!;
    expect(effect).not.toBeNull();
    expect(
      effectRow.compareDocumentPosition(scopeRow) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false })),
    );
    await act(async () => (effect as HTMLButtonElement).click());
    expect(localStorage.getItem("monocode.newThreadBackgroundEffect")).toBe(
      "dither",
    );
    expect(effect.getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain(
      "Rebuilds the artwork with a dithered color palette.",
    );
  });

  it("previews and restores Haze with the existing empty-chat visibility", async () => {
    localStorage.setItem("monocode.chatBackgroundPath", "/background.png");
    localStorage.setItem("monocode.chatBackgroundEmptyOpacity", "0.4");
    await render("appearance");

    const option = container.querySelector<HTMLButtonElement>(
      "#new-thread-background-effect-gradient-blur",
    )!;
    expect(option.textContent).toBe("Haze");
    await act(async () => option.click());

    const preview = container.querySelector<HTMLElement>(
      ".gradient-blur-background",
    )!;
    expect(option.getAttribute("aria-checked")).toBe("true");
    expect(preview.style.opacity).toBe("0.4");
    expect(preview.querySelectorAll("span")).toHaveLength(2);
    expect(localStorage.getItem("monocode.newThreadBackgroundEffect")).toBe(
      "gradient-blur",
    );

    await render("providers");
    await render("appearance");
    expect(
      container
        .querySelector("#new-thread-background-effect-gradient-blur")
        ?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(container.querySelector(".gradient-blur-background")).not.toBeNull();
  });

  it("manages named accounts independently for each supported provider", async () => {
    saveProviderAccount({
      id: "account-work",
      provider: "codex",
      label: "Wrk",
    });
    await render("providers");

    expect(container.textContent).toContain("Claude Code");
    expect(container.textContent).toContain("Codex");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Rename Default account"]',
        )!
        .click(),
    );
    const defaultInput = container.querySelector<HTMLInputElement>(
      '[aria-label="Rename Claude Code account"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(defaultInput, "Primary");
      defaultInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[type="submit"]')!
        .click(),
    );
    expect(providerAccounts("claude")[0]?.label).toBe("Primary");

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Rename Wrk"]')!
        .click(),
    );
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Rename Codex account"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "Work");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[type="submit"]')!
        .click(),
    );
    expect(providerAccounts("codex")[1]?.label).toBe("Work");

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Remove Work"]')!
        .click(),
    );
    expect(ask).toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("provider_account_remove", {
      provider: "codex",
      accountId: "account-work",
    });
    expect(providerAccounts("codex")).toHaveLength(1);
  });

  it("validates and stores Codex and OpenCode binary overrides", async () => {
    let failAutoCodex = false;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      const payload = args as { binaryPath?: string } | undefined;
      if (command === "harness_resolve_configured") {
        return { path: payload?.binaryPath };
      }
      if (command === "harness_resolve_codex") {
        if (failAutoCodex && payload?.binaryPath == null) {
          throw new Error("Codex auto-detection failed");
        }
        return { path: payload?.binaryPath ?? "/auto/codex" };
      }
      if (command === "harness_resolve_opencode") {
        return { path: payload?.binaryPath ?? "/auto/opencode" };
      }
      if (command === "harness_exec") {
        if (payload?.binaryPath === "/bad/codex") {
          throw new Error("Codex failed to start");
        }
        return payload?.binaryPath?.includes("opencode")
          ? "opencode 1.18.32"
          : "codex-cli 0.156.1";
      }
      return undefined;
    });
    await render("providers");

    const details = container.querySelector<HTMLButtonElement>(
      '[aria-label="Show Codex CLI details"]',
    )!;
    await act(async () => details.click());
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          '[aria-label="Open Codex CLI location"]',
        )!
        .click(),
    );
    expect(invoke).toHaveBeenCalledWith("reveal_path", {
      path: "/auto/codex",
    });

    const save = async (provider: "Codex" | "OpenCode", path: string) => {
      const id = `${provider.toLowerCase()}-binary-path`;
      if (!document.querySelector(`#${id}`)) {
        if (!document.querySelector(`[aria-label="Edit ${provider} CLI path"]`)) {
          await act(async () =>
            container
              .querySelector<HTMLButtonElement>(
                `[aria-label^="Show ${provider} CLI details"]`,
              )!
              .click(),
          );
        }
        await act(async () =>
          document
            .querySelector<HTMLButtonElement>(
              `[aria-label="Edit ${provider} CLI path"]`,
            )!
            .click(),
        );
      }
      const input = document.querySelector<HTMLInputElement>(`#${id}`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(input, path);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => input.closest("form")!.requestSubmit());
    };

    await save("Codex", "/opt/codex/bin/codex");
    await save("OpenCode", "/opt/opencode/bin/opencode");
    expect(
      JSON.parse(
        localStorage.getItem("monocode.providerBinaryPaths.v1") ?? "{}",
      ),
    ).toEqual({
      codex: "/opt/codex/bin/codex",
      opencode: "/opt/opencode/bin/opencode",
    });
    await act(async () => details.click());
    expect(document.body.textContent).toContain("/opt/codex/bin/codex");
    expect(document.body.textContent).toContain("codex-cli 0.156.1");
    expect(document.body.textContent).toContain("Restart required");
    await act(async () => details.click());
    const openCodeDetails = container.querySelector<HTMLButtonElement>(
      '[aria-label^="Show OpenCode CLI details"]',
    )!;
    await act(async () => openCodeDetails.click());
    expect(document.body.textContent).toContain("/opt/opencode/bin/opencode");
    expect(document.body.textContent).toContain("opencode 1.18.32");
    await act(async () => openCodeDetails.click());

    await save("Codex", "/bad/codex");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Codex failed to start",
    );
    expect(container.textContent).not.toContain("/opt/codex/bin/codex");
    expect(
      JSON.parse(
        localStorage.getItem("monocode.providerBinaryPaths.v1") ?? "{}",
      ).codex,
    ).toBe("/opt/codex/bin/codex");
    await act(async () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => button.textContent === "Cancel",
      )!.click(),
    );
    expect(document.querySelector('[aria-label="Retry Codex configured path"]')).not.toBeNull();

    failAutoCodex = true;
    await save("Codex", "");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Codex auto-detection failed",
    );
    expect(
      JSON.parse(
        localStorage.getItem("monocode.providerBinaryPaths.v1") ?? "{}",
      ).codex,
    ).toBe("/opt/codex/bin/codex");

    failAutoCodex = false;
    await save("Codex", "");
    expect(
      JSON.parse(
        localStorage.getItem("monocode.providerBinaryPaths.v1") ?? "{}",
      ).codex,
    ).toBeUndefined();
    await act(async () => details.click());
    expect(document.body.textContent).toContain("/auto/codex");
    expect(document.body.textContent).toContain("Auto-detected");
  });

  it("offers manual auto-detect retry when a CLI is missing", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "harness_resolve_codex") {
        throw new Error("Codex CLI not found");
      }
      return undefined;
    });
    await render("providers");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Show Codex CLI details"]',
        )!
        .click(),
    );
    const retry = document.querySelector<HTMLButtonElement>(
      '[aria-label="Retry Codex auto-detect"]',
    )!;
    expect(retry).not.toBeNull();
    await act(async () => retry.click());
    expect(invoke).toHaveBeenCalledWith("harness_resolve_codex", undefined);
  });

  it("reopens, scrolls to, focuses and highlights the same project on a repeated notification settings request", async () => {
    vi.useFakeTimers();
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const toTop = vi.spyOn(HTMLElement.prototype, "scrollTo");
    rememberNotificationProjects([
      {
        id: "repository:github.com/work/app",
        name: "work/app",
        detail: "github.com",
        kind: "repository",
        paths: ["/repo"],
      },
    ]);
    const shortcut = {
      anchor: "project-notifications" as const,
      notificationProjectPath: "/repo",
      notificationSettingsRequest: 1,
    };
    await render("notifications", shortcut);
    const project = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Notification categories for work/app"]',
    )!;
    const card = project.closest("fieldset")!;
    const section = container.querySelector(
      '[data-setting-id="project-notifications"]',
    )!;
    const highlight = () => section.querySelector(".border-accent\\/60");
    expect(highlight()).not.toBeNull();
    expect(project.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(card);
    // The page starts at its top first, and only then scrolls to the card.
    expect(Math.max(...toTop.mock.invocationCallOrder)).toBeLessThan(
      Math.min(...scroll.mock.invocationCallOrder),
    );

    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(highlight()).toBeNull();
    await act(async () => project.click());
    expect(project.getAttribute("aria-expanded")).toBe("false");
    const search = container.querySelector<HTMLInputElement>(
      '[aria-label="Search settings"]',
    )!;
    search.focus();
    expect(document.activeElement).toBe(search);
    scroll.mockClear();

    await render("notifications", { ...shortcut, notificationSettingsRequest: 2 });

    expect.soft(project.getAttribute("aria-expanded")).toBe("true");
    expect.soft(scroll).toHaveBeenCalledWith({ block: "nearest" });
    expect.soft(scroll.mock.contexts).toContain(card);
    expect.soft(document.activeElement === card).toBe(true);
    expect.soft(highlight()).not.toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(highlight()).toBeNull();
    expect(project.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(card);
  });

  it("clears the project shortcut highlight after 1.8 seconds while keeping its project open and focused", async () => {
    vi.useFakeTimers();
    rememberNotificationProjects([
      {
        id: "repository:github.com/work/app",
        name: "work/app",
        detail: "github.com",
        kind: "repository",
        paths: ["/repo"],
      },
    ]);
    await render("notifications", {
      anchor: "project-notifications",
      notificationProjectPath: "/repo",
    });
    const section = container.querySelector(
      '[data-setting-id="project-notifications"]',
    )!;
    const project = section.querySelector(
      'button[aria-label="Notification categories for work/app"]',
    )!;
    expect(section.querySelector(".border-accent\\/60")).not.toBeNull();
    expect(project.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(project.closest("fieldset"));

    await act(async () => vi.advanceTimersByTimeAsync(1800));

    expect(section.querySelector(".border-accent\\/60")).toBeNull();
    expect(project.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(project.closest("fieldset"));
  });

  it("gives every section a rail group", () => {
    const groups = new Set(SETTINGS_SECTIONS.map((section) => section.group));
    expect([...groups]).toEqual(["basics", "projects", "agents", "connections"]);
  });

  it("indexes each setting once", () => {
    const ids = SETTINGS_INDEX.map((entry) => entry.id);
    expect(ids).toEqual([...new Set(ids)]);
  });

  it("lets files open as normal top-bar tabs", async () => {
    await render("general");
    const control = container.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="File tabs"]',
    )!;
    const [besideChat, topBar] = Array.from(
      control.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    );

    expect(besideChat?.getAttribute("aria-checked")).toBe("true");
    expect(topBar?.getAttribute("aria-checked")).toBe("false");

    await act(async () => topBar?.click());

    expect(topBar?.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("monocode.fileTabMode")).toBe("workspace");
  });

  it("offers tab animations as an opt-in", async () => {
    await render("general");
    const control = container.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Tab animations"]',
    )!;

    expect(control.getAttribute("aria-checked")).toBe("false");
    await act(async () => control.click());
    expect(control.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("monocode.tabAnimationsEnabled")).toBe("1");
  });

  it("changes Classic sidebar density and restores Compact with the defaults", async () => {
    await render("appearance");
    const options = (label: string) =>
      container.querySelectorAll<HTMLButtonElement>(
        `[role="radiogroup"][aria-label="${label}"] [role="radio"]`,
      );
    const [compact, comfortable] = options("Sidebar density");
    expect(compact.getAttribute("aria-checked")).toBe("true");
    await act(async () => comfortable.click());
    expect(loadSidebarDensity()).toBe("comfortable");
    expect(comfortable.getAttribute("aria-checked")).toBe("true");

    await act(async () => options("Layout")[1].click());
    expect(options("Sidebar density")).toHaveLength(0);
    const restore = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Restore defaults",
    )!;
    await act(async () => restore.click());
    expect(loadSidebarDensity()).toBe("compact");
    expect(options("Sidebar density")[0].getAttribute("aria-checked")).toBe("true");
  });

  it("defaults to the icon rail and lets users hide it", async () => {
    await render("appearance");
    let control = container.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Collapsed project rail"]',
    )!;
    let [iconRail, hidden] = Array.from(
      control.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    );

    expect(iconRail?.getAttribute("aria-checked")).toBe("true");
    expect(hidden?.getAttribute("aria-checked")).toBe("false");

    await act(async () => hidden?.click());

    expect(hidden?.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("monocode.collapsedProjectRailMode")).toBe(
      "hidden",
    );

    await act(async () => root.unmount());
    root = createRoot(container);
    await render("appearance");

    control = container.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Collapsed project rail"]',
    )!;
    [iconRail, hidden] = Array.from(
      control.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    );
    expect(iconRail?.getAttribute("aria-checked")).toBe("false");
    expect(hidden?.getAttribute("aria-checked")).toBe("true");
  });

  it("switches project order and restores last used with the defaults", async () => {
    const onProjectRailSortChange = vi.fn();
    await render("appearance", { onProjectRailSortChange });
    const lastUsed = container.querySelector<HTMLButtonElement>(
      "#project-rail-sort-lastused",
    )!;
    const manual = container.querySelector<HTMLButtonElement>(
      "#project-rail-sort-manual",
    )!;
    expect(lastUsed.getAttribute("aria-checked")).toBe("true");
    await act(async () => manual.click());
    expect(manual.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("monocode.projectRailSort")).toBe("manual");
    expect(onProjectRailSortChange).toHaveBeenCalledWith("manual");

    const restore = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Restore defaults",
    )!;
    await act(async () => restore.click());
    expect(lastUsed.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("monocode.projectRailSort")).toBe("lastUsed");
    expect(onProjectRailSortChange).toHaveBeenLastCalledWith("lastUsed");
  });

  it("keeps the app and rail on the saved order when storage is full", async () => {
    const onProjectRailSortChange = vi.fn();
    await render("appearance", { onProjectRailSortChange });
    vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    const manual = container.querySelector<HTMLButtonElement>(
      "#project-rail-sort-manual",
    )!;
    await act(async () => manual.click());
    expect(manual.getAttribute("aria-checked")).toBe("false");
    expect(onProjectRailSortChange).not.toHaveBeenCalledWith("manual");
  });

  it("finds Solid by its panel and opacity keywords", () => {
    for (const query of ["solid", "opaque", "flat", "panels"]) {
      expect(searchSettings(query)).toContainEqual(
        expect.objectContaining({ settingId: "solid-theme", label: "Solid" }),
      );
    }
  });

  it("shows Solid colors that sync brought in, and resets them with the defaults", async () => {
    await render("appearance");
    const toggle = () =>
      container.querySelector<HTMLButtonElement>(
        '[data-setting-id="solid-theme"] [role="switch"]',
      )!;
    const chat = () =>
      container
        .querySelector('[data-setting-id="solid-colors"]')
        ?.querySelector('button[aria-label^="Chat color"]')
        ?.getAttribute("aria-label");
    expect(toggle().getAttribute("aria-label")).toBe("Solid");
    expect(container.textContent).toContain(
      "Solid dark panels with soft corners. No glass, no hairlines.",
    );
    expect(toggle().getAttribute("aria-checked")).toBe("false");

    localStorage.setItem("monocode.solidTheme", "1");
    localStorage.setItem(
      "monocode.solidPalette",
      JSON.stringify({
        rail: "#0a0c10",
        sidebar: "#11141a",
        bar: "#0a0c10",
        pane: "#171b22",
        composer: "#212630",
        footer: "#0a0c10",
        accent: "#6ea8ff",
      }),
    );
    await act(async () => {
      window.dispatchEvent(new Event(PREFERENCES_APPLIED));
    });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(chat()).toBe("Chat color, #171b22");
    expect(container.textContent).toContain("Solid colors");
    expect(container.textContent).toContain(
      "Solid fills each area with its own color.",
    );
    expect(container.textContent).toContain(
      "Solid picks dark or light from its chat color. Your choice returns when Solid is off.",
    );

    const restore = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent?.trim() === "Restore defaults")!;
    await act(async () => restore.click());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(localStorage.getItem("monocode.solidPalette")).toBeNull();

    await act(async () => toggle().click());
    expect(chat()).toBe("Chat color, #1b1b1b");
    await act(async () => toggle().click());
    expect(document.documentElement.classList.contains("theme-solid")).toBe(
      false,
    );
    document.documentElement.style.removeProperty("zoom");
  });

  it("sets interface scale from a menu instead of a live slider", async () => {
    await render("appearance");
    const row = container.querySelector('[data-setting-id="interface-scale"]')!;
    expect(row.querySelector('input[type="range"]')).toBeNull();
    const trigger = row.querySelector<HTMLButtonElement>(
      '[aria-haspopup="listbox"]',
    )!;
    expect(trigger.getAttribute("aria-label")).toBe("Interface scale: 100%");

    await act(async () => trigger.click());
    const option = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ).find((node) => node.textContent?.includes("150%"));
    expect(option).toBeTruthy();
    await act(async () => option!.click());

    expect(localStorage.getItem("monocode.uiScale")).toBe("1.5");
    expect(trigger.getAttribute("aria-label")).toBe("Interface scale: 150%");
    document.documentElement.style.removeProperty("zoom");
  });

  it("reports collapsed project rail changes to the app shell", async () => {
    const onCollapsedProjectRailModeChange = vi.fn();
    await render("appearance", {
      collapsedProjectRailMode: "compact",
      onCollapsedProjectRailModeChange,
    });
    const control = container.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Collapsed project rail"]',
    )!;
    const hidden =
      control.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1];

    await act(async () => hidden?.click());

    expect(onCollapsedProjectRailModeChange).toHaveBeenCalledWith("hidden");
  });

  // The search index is hand-maintained; this is what keeps it honest.
  it.each(
    [...new Set(SETTINGS_INDEX.map((entry) => entry.section))].map(
      (section) => ({ section }),
    ),
  )(
    "renders every indexed setting on the $section page",
    async ({ section }) => {
      // Projects has a list and, one click in, each project's own page.
      await render(section, { onArchiveProject: vi.fn(), onDeleteProject: vi.fn() });
      const ids = new Set(renderedSettingIds());
      if (section === "projects") {
        await render(section, {
          onArchiveProject: vi.fn(),
          onDeleteProject: vi.fn(),
          projectRequest: { path: "/repo" },
        });
        for (const id of renderedSettingIds()) ids.add(id);
      }
      const hidden = loadInsetLayout()
        ? INSET_LAYOUT_HIDDEN_SETTINGS
        : CLASSIC_LAYOUT_HIDDEN_SETTINGS;
      const expected = SETTINGS_INDEX.filter(
        (entry) =>
          entry.section === section &&
          !hidden.has(entry.id) &&
          // The saved places need the real app to read where this Mac is.
          entry.id !== "ring-places",
      ).map((entry) => entry.id);
      expect([...ids].sort()).toEqual(expected.sort());
    },
  );

  it("shows path details for every Agent CLI", async () => {
    await render("providers");
    expect(
      vi.mocked(invoke).mock.calls.some(([command]) => command === "harness_exec"),
    ).toBe(false);
    for (const harness of HARNESSES) {
      expect(
        container.querySelector(
          `[aria-label="Show ${HARNESS_TITLE[harness]} CLI details"]`,
        ),
      ).not.toBeNull();
    }
  });

  it("returns focus to the CLI trigger when the details popover closes", async () => {
    await render("providers");
    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label="Show Codex CLI details"]',
    )!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps location failures separate from CLI check failures", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "harness_resolve_codex") return { path: "/auto/codex" };
      if (command === "harness_exec") return "codex-cli 0.156.1";
      if (command === "reveal_path") throw new Error("File manager unavailable");
      return undefined;
    });
    await render("providers");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Show Codex CLI details"]',
        )!
        .click(),
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          '[aria-label="Open Codex CLI location"]',
        )!
        .click(),
    );
    expect(document.body.textContent).toContain(
      "Could not open the CLI location: File manager unavailable",
    );
  });

  it("only tags rows that search can find", async () => {
    for (const section of SETTINGS_SECTIONS.map((item) => item.id)) {
      if (section === "skills") continue;
      await render(section);
      const ids = renderedSettingIds();
      if (section === "projects") {
        await render(section, { projectRequest: { path: "/repo" } });
        ids.push(...renderedSettingIds());
      }
      for (const id of ids) {
        expect(
          SETTINGS_INDEX.some((entry) => entry.id === id),
          `${section}: ${id}`,
        ).toBe(true);
      }
    }
  });
});

describe("settings search", () => {
  async function type(value: string) {
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Search settings"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return input;
  }

  function options(): HTMLButtonElement[] {
    return Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    );
  }

  it("finds a setting that lives on another page", async () => {
    await render("general");
    await type("pacman");
    expect(options().map((item) => item.textContent)).toEqual([
      "Empty session gamesChat",
    ]);

    await act(async () => options()[0]!.click());
    expect(onSelectSection).toHaveBeenCalledWith("chat");
  });

  it("finds and reveals project notifications separately from global notifications", async () => {
    await render("general");
    await type("project notifications");
    expect(options().map((item) => item.textContent)).toEqual([
      "Project notificationsNotifications",
    ]);

    await act(async () => options()[0]!.click());
    expect(onSelectSection).toHaveBeenCalledWith("notifications");
    await render("notifications");
    const section = container.querySelector(
      '[data-setting-id="project-notifications"]',
    );
    expect(
      section?.querySelector('[aria-label="Project notifications"]'),
    ).not.toBeNull();
    expect(section?.querySelector(".border-accent\\/60")).not.toBeNull();
  });

  // A page whose name starts with the query beats a setting that merely
  // mentions it; anything weaker loses to the settings themselves.
  it("ranks a page against the settings that mention it", async () => {
    await render("general");
    await type("archive");
    expect(
      options().map((item) => item.querySelector("span")!.textContent),
    ).toEqual([
      "Archive",
      "Archive a chat when its pull request is merged",
      "Archive project",
      "Show archived in the sidebar",
    ]);

    await type("notification");
    expect(
      options().map((item) => item.querySelector("span")!.textContent),
    ).toEqual([
      "Notifications",
      "Notifications for this project",
      "Project notifications",
      "Banners",
      "Claude Code hooks",
    ]);
  });

  it("closes the results without touching the page when cleared", async () => {
    await render("general");
    const input = await type("sounds");
    expect(options().length).toBeGreaterThan(0);
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Clear settings search"]',
        )!
        .click();
    });
    expect(options()).toHaveLength(0);
    expect(input.value).toBe("");
    expect(onSelectSection).not.toHaveBeenCalled();
  });

  it("lists Escape stopping a session without a recorder", async () => {
    await render("keybindings");
    const row = [...container.querySelectorAll("span")].find(
      (span) => span.textContent === "Session: Stop",
    )?.parentElement;
    expect(row?.textContent).toContain("Esc");
    expect(
      container.querySelector('[aria-label="Change Session: Stop shortcut"]'),
    ).toBeNull();
  });

  it("records a custom keybinding from the key cell", async () => {
    await render("keybindings");
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;
    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "KeyM",
          key: "m",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

    expect(localStorage.getItem("monocode.keybindingOverrides")).toBe(
      '{"App: Search":{"shortcut":"Control+Shift+KeyM"}}',
    );
    expect(input.value).toBe("Ctrl+Shift+M");
  });

  it("lets Tab leave the recorder and keeps Cmd+Delete recordable", async () => {
    await render("keybindings");
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;

    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Tab",
          key: "Tab",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(container.textContent).not.toContain("Del disables");

    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Delete",
          key: "Delete",
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(localStorage.getItem("monocode.keybindingOverrides")).toBe(
      '{"App: Search":{"shortcut":"Command+Delete"}}',
    );
  });

  it("surfaces a storage failure instead of silently dropping the change", async () => {
    await render("keybindings");
    (
      localStorage as unknown as {
        setItem: (key: string, value: string) => void;
      }
    ).setItem = () => {
      throw new Error("quota exceeded");
    };
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;
    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "KeyY",
          key: "y",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

    expect(container.textContent).toContain("Could not save shortcuts");
  });

  it("records an Alt shortcut on a keybinding row", async () => {
    await render("keybindings");
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;
    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "KeyM",
          key: "m",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

    expect(localStorage.getItem("monocode.keybindingOverrides")).toBe(
      '{"App: Search":{"shortcut":"Option+KeyM"}}',
    );
    expect(input.value).toBe("Alt+M");
  });

  it("disables and restores an individual keybinding", async () => {
    await render("keybindings");
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;
    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Backspace",
          key: "Backspace",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

    expect(localStorage.getItem("monocode.keybindingOverrides")).toBe(
      '{"App: Search":{"disabled":true}}',
    );
    expect(input.value).toBe("Disabled");

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Reset App: Search shortcut"]',
        )!
        .click(),
    );
    expect(localStorage.getItem("monocode.keybindingOverrides")).toBeNull();
  });

  it("leaves out what Solid replaces, and only that", async () => {
    const hidden = loadInsetLayout()
      ? INSET_LAYOUT_HIDDEN_SETTINGS
      : CLASSIC_LAYOUT_HIDDEN_SETTINGS;
    await render("appearance");
    const before = renderedSettingIds();
    await type("accent color");
    expect(options().map((item) => item.textContent)).toContain("Accent colorAppearance");

    await act(async () => root.unmount());
    root = createRoot(container);
    localStorage.setItem("monocode.solidTheme", "1");
    await render("appearance");
    const gone = before.filter((id) => !renderedSettingIds().includes(id));
    expect(gone.sort()).toEqual(
      [...SOLID_HIDDEN_SETTINGS].filter((id) => !hidden.has(id)).sort(),
    );
    await type("accent color");
    expect(options().map((item) => item.textContent)).not.toContain("Accent colorAppearance");
  });

  it("scrolls to a row that appears only once its settings are read", async () => {
    const rest = vi.mocked(invoke).getMockImplementation()!;
    let load!: (text: string | null) => void;
    const file = new Promise<string | null>((resolve) => { load = resolve; });
    // A failed read empties the store's cache, so the page has to read again.
    vi.mocked(invoke).mockRejectedValueOnce(new Error("unreadable"));
    await loadOperatorPolicy({ fresh: true }).catch(() => undefined);
    vi.mocked(invoke).mockImplementation(async (command, args) =>
      command === "operator_policy_load" ? file : rest(command, args));
    const scrolled: string[] = [];
    const scroll = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(function (this: HTMLElement) { scrolled.push(this.id); });

    await render("models");
    await type("models for each job");
    await act(async () => options()[0]!.click());
    expect(container.querySelector("#setting-role-models")).toBeNull();
    expect(scrolled).not.toContain("setting-role-models");

    await act(async () => load(null));
    await vi.waitFor(() => expect(scrolled).toContain("setting-role-models"));
    scroll.mockRestore();
  });

  it("reveals a setting on the current page", async () => {
    await render("general");
    await type("format on save");
    await act(async () => options()[0]!.click());
    expect(onSelectSection).not.toHaveBeenCalled();
    const row = container.querySelector('[data-setting-id="format-on-save"]')!;
    expect(row.className).toContain("bg-accent/10");
  });
});

describe("a project's own agents", () => {
  const openRepo = () =>
    render("projects", { projectRequest: { path: "/repo" } });

  it("lets a project pin the usual default agent while new chats follow the last pick", async () => {
    localStorage.setItem(
      "monocode.lastModel",
      JSON.stringify({ harness: "claude", model: "claude:opus-5" }),
    );
    await openRepo();

    const claudeRow = container
      .querySelector('[aria-label^="Claude Code model"]')!
      .closest(".settings-row")!;
    const pin = Array.from(
      claudeRow.querySelectorAll<HTMLButtonElement>("button"),
    ).find((node) => node.textContent?.trim() === "Use by default");
    expect(pin).toBeTruthy();
    expect(pin!.disabled).toBe(false);
    await act(async () => pin!.click());
    expect(loadProjectProviderSettings("/repo").defaultHarness).toBe("claude");
  });

  it("inherits the usual default agent and picker visibility", async () => {
    localStorage.setItem("monocode.newChatModel", "default");
    localStorage.setItem(
      "monocode.lastModel",
      JSON.stringify({ harness: "claude", model: "claude:opus-5" }),
    );
    localStorage.setItem(
      "monocode.hiddenPickerProviders",
      JSON.stringify(["cursor"]),
    );
    await openRepo();

    // A project with no choice of its own shows the usual default agent.
    const claudeRow = container
      .querySelector('[aria-label^="Claude Code model"]')!
      .closest(".settings-row")!;
    const claudeDefault = Array.from(
      claudeRow.querySelectorAll<HTMLButtonElement>("button"),
    ).find((node) => node.textContent?.trim() === "Default");
    expect(claudeDefault).toBeTruthy();

    // Picker visibility also follows the choice made for every project.
    expect(
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Show Claude Code in the model picker"]',
        )!
        .getAttribute("aria-checked"),
    ).toBe("true");
    const cursorToggle = container.querySelector<HTMLButtonElement>(
      '[aria-label="Show Cursor in the model picker"]',
    )!;
    expect(cursorToggle.getAttribute("aria-checked")).toBe("false");
    // The project toggle cannot bring back an agent hidden everywhere, so it
    // is locked and explained.
    expect(cursorToggle.hasAttribute("disabled")).toBe(true);
    expect(cursorToggle.closest(".settings-row")?.textContent).toContain(
      "Hidden everywhere",
    );
  });
});

describe("alert switches", () => {
  it("follow a change saved in another window", async () => {
    await render("notifications");
    const on = (label: string) =>
      container
        .querySelector(`[role="switch"][aria-label="${label}"]`)
        ?.getAttribute("aria-checked");
    expect([on("Sounds"), on("Banners")]).toEqual(["true", "false"]);
    act(() => {
      for (const [key, value] of [["monocode.sounds", "0"], ["monocode.notifications", "1"]]) {
        localStorage.setItem(key, value);
        window.dispatchEvent(new StorageEvent("storage", { key }));
      }
    });
    expect([on("Sounds"), on("Banners")]).toEqual(["false", "true"]);
  });
});

describe("a switch on the General page", () => {
  it("follows a change saved in another window", async () => {
    await render("general");
    const on = () =>
      container.querySelector('[role="switch"][aria-label="Format on save"]')?.getAttribute("aria-checked");
    const before = loadFormatOnSave();
    expect(on()).toBe(String(before));
    act(() => {
      saveFormatOnSave(!before);
      window.dispatchEvent(new StorageEvent("storage", { key: "monocode.formatOnSave" }));
    });
    expect(on()).toBe(String(!before));
  });
});

describe("switches on the other pages", () => {
  it.each([
    ["general", "Close to tray", "monocode.closeToTray"],
    ["chat", "Anchor prompts to top", "monocode.transcriptAnchor"],
    ["providers", "Claude Code hooks", "monocode.claudeHooks"],
  ] as const)("%s: %s follows a change saved in another window", async (page, label, key) => {
    await render(page);
    const on = () =>
      container.querySelector(`[role="switch"][aria-label="${label}"]`)?.getAttribute("aria-checked");
    const before = on();
    expect(["true", "false"]).toContain(before);
    act(() => {
      localStorage.setItem(key, before === "true" ? "0" : "1");
      window.dispatchEvent(new StorageEvent("storage", { key }));
    });
    expect(on()).toBe(before === "true" ? "false" : "true");
  });
});

describe("a feature switched off and on again", () => {
  it("follows its usual setting again", async () => {
    clearFeatureSwitchTestOverride();
    try {
      await render("features");
      const cost = () => container.querySelector<HTMLElement>('[role="switch"][aria-label="Cost"]')!;
      act(() => cost().click());
      expect(readStoredOverrides()).toEqual({ cost: false });
      act(() => cost().click());
      expect(cost().getAttribute("aria-checked")).toBe("true");
      expect(readStoredOverrides()).toEqual({});
    } finally {
      forceAllFeaturesOn(true);
    }
  });
});

describe("the usual agent", () => {
  it("follows a change saved in another window", async () => {
    await render("providers");
    const usual = () =>
      [...container.querySelectorAll("[aria-label$=' CLI details']")]
        .filter((details) =>
          [...(details.closest(".settings-row")?.querySelectorAll("button:disabled") ?? [])].some(
            (node) => node.textContent?.trim() === "Default",
          ),
        )
        .map((details) => details.getAttribute("aria-label"));
    const key = "monocode.lastModel";
    for (const [harness, model, label] of [
      ["claude", "claude:opus-5", "Show Claude Code CLI details"],
      ["cursor", "composer-2.5", "Show Cursor CLI details"],
    ]) {
      act(() => {
        localStorage.setItem(key, JSON.stringify({ harness, model }));
        window.dispatchEvent(new StorageEvent("storage", { key }));
      });
      expect(usual()).toEqual([label]);
    }
  });
});

describe("agents hidden from the picker", () => {
  it("follow a change saved in another window", async () => {
    await render("providers");
    const shown = () =>
      container
        .querySelector('[aria-label="Show Cursor in the model picker"]')
        ?.getAttribute("aria-checked");
    expect(shown()).toBe("true");
    act(() => {
      const key = "monocode.hiddenPickerProviders";
      localStorage.setItem(key, JSON.stringify(["cursor"]));
      window.dispatchEvent(new StorageEvent("storage", { key }));
    });
    expect(shown()).toBe("false");
  });
});

describe("services that are off", () => {
  it("says where to turn them on", async () => {
    forceAllFeaturesOn(false);
    try {
      await render("inbox");
      expect(container.textContent).toContain(
        "GitLab, Azure DevOps, Jira, Linear",
      );
      const open = [
        ...container.querySelectorAll<HTMLButtonElement>("button"),
      ].find((node) => node.textContent === "Open Features")!;
      await act(async () => open.click());
      expect(onSelectSection).toHaveBeenCalledWith("features");
    } finally {
      forceAllFeaturesOn(true);
    }
  });
});

describe("settings that had no page before", () => {
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label^="${label}:"]`)!;

  it("sets how long a chat gets before a fresh one is offered", async () => {
    await render("chat");
    expect(handoffContextMark()).toBe(150_000);
    await act(async () => button("Offer a fresh chat").click());
    const never = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ].find((node) => node.textContent?.trim() === "Never")!;
    await act(async () => never.click());
    expect(handoffContextMark()).toBe(Infinity);
    expect(button("Offer a fresh chat").textContent).toContain("Never");
  });

  it("shows both Notes switches as one", async () => {
    await render("features");
    const notes = () =>
      container.querySelector<HTMLButtonElement>(
        '[role="switch"][aria-label="Notes"]',
      )!;
    if (notes().getAttribute("aria-checked") !== "true") {
      await act(async () => notes().click());
    }
    expect(loadNotesPreference()).toBe(true);
    await act(async () => notes().click());
    expect(notes().getAttribute("aria-checked")).toBe("false");
    expect(loadNotesPreference()).toBe(false);
    await act(async () => notes().click());
    expect(notes().getAttribute("aria-checked")).toBe("true");
    expect(loadNotesPreference()).toBe(true);
  });
});

describe("the projects page", () => {
  const switchFor = (label: string) =>
    container.querySelector<HTMLButtonElement>(
      `[role="switch"][aria-label="${label}"]`,
    );

  it("opens a project from the list and goes back with the breadcrumb", async () => {
    await render("projects");
    expect(switchFor("Private: repo")).not.toBeNull();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Open repo"]')!.click(),
    );
    expect(switchFor("Private project")).not.toBeNull();
    const back = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent === "Projects",
    )!;
    await act(async () => back.click());
    expect(switchFor("Private project")).toBeNull();
    expect(switchFor("Private: repo")).not.toBeNull();
  });

  it("opens straight on the project the app asks for, again and again", async () => {
    const recents = [{ path: "/other", openedAt: 1 }];
    await render("projects", { recents, projectRequest: { path: "/other" } });
    expect(container.querySelector("h1")?.textContent).toBe("other");
    await render("projects", { recents, projectRequest: { path: null } });
    expect(switchFor("Private: other")).not.toBeNull();
    await render("projects", { recents, projectRequest: { path: "/other" } });
    expect(container.querySelector("h1")?.textContent).toBe("other");
  });

  it("starts at the list again after another page", async () => {
    await render("projects", { projectRequest: { path: "/repo" } });
    const request = { path: "/repo" };
    await render("general", { projectRequest: request });
    await render("projects", { projectRequest: request });
    expect(switchFor("Private: repo")).not.toBeNull();
  });
});
