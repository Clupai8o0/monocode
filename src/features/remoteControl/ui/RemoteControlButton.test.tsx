// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

vi.mock("qrcode", () => ({
  default: {
    toDataURL: vi.fn().mockResolvedValue("data:image/png;base64,qr"),
  },
}));

vi.mock("../../../integrations/harness/providers/claude/claude", () => ({
  setClaudeRemoteControl: vi.fn().mockReturnValue(false),
}));

vi.mock("../model/remoteControlStore", () => ({
  useRemoteControl: vi.fn(),
  setRemoteControlWanted: vi.fn(),
  setRemoteControlState: vi.fn(),
}));

import { setClaudeRemoteControl } from "../../../integrations/harness/providers/claude/claude";
import {
  setRemoteControlState,
  setRemoteControlWanted,
  useRemoteControl,
} from "../model/remoteControlStore";
import { RemoteControlButton } from "./RemoteControlButton";

const mockedUse = vi.mocked(useRemoteControl);
const mockedWanted = vi.mocked(setRemoteControlWanted);
const mockedState = vi.mocked(setRemoteControlState);
const mockedClaude = vi.mocked(setClaudeRemoteControl);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mockedUse.mockReset();
  mockedWanted.mockReset();
  mockedState.mockReset();
  mockedClaude.mockReset();
  mockedClaude.mockReturnValue(false);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("RemoteControlButton", () => {
  it("opens the popover and toggles waiting state when Claude is not running", () => {
    mockedUse.mockReturnValue({ status: "off" });
    act(() => {
      root.render(<RemoteControlButton sessionId="sess-1" />);
    });
    const trigger = container.querySelector<HTMLButtonElement>(
      "[data-remote-control]",
    )!;
    expect(trigger).not.toBeNull();
    act(() => trigger.click());

    const toggle = document.querySelector<HTMLButtonElement>(
      '[role="switch"]',
    )!;
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    act(() => toggle.click());
    expect(mockedWanted).toHaveBeenCalledWith("sess-1", true);
    expect(mockedClaude).toHaveBeenCalledWith("sess-1", true);
    expect(mockedState).toHaveBeenCalledWith("sess-1", { status: "waiting" });
  });

  it("shows session link controls when on with a url", async () => {
    mockedUse.mockReturnValue({
      status: "on",
      url: "https://example.com/rc",
    });
    act(() => {
      root.render(<RemoteControlButton sessionId="sess-2" />);
    });
    act(() => {
      container.querySelector<HTMLButtonElement>("[data-remote-control]")!.click();
    });
    expect(
      document.querySelector("[data-remote-control-link]"),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("https://example.com/rc");
  });
});