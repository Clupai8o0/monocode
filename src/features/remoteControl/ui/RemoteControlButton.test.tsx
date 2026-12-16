// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import QRCode from "qrcode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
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

  it("renders a synchronous inline SVG QR code with path data when on with a url", () => {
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
    const svg = document.querySelector<SVGSVGElement>(
      'svg[aria-label="QR code for this session\'s Remote Control link"]',
    );
    expect(svg).not.toBeNull();
    const path = svg?.querySelector("path");
    expect(path?.getAttribute("d")).toMatch(/^M\d+ \d+h\d+v1h-\d+z/);
    expect(path?.getAttribute("fill")).toBe("#000000");
    expect(
      document.querySelector("[data-remote-control-link]"),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("https://example.com/rc");
  });

  it("shows a fallback and keeps the link when QR drawing fails", () => {
    const spy = vi.spyOn(QRCode, "create").mockImplementationOnce(() => {
      throw new Error("boom");
    });
    try {
      mockedUse.mockReturnValue({
        status: "on",
        url: "https://example.com/rc",
      });
      act(() => {
        root.render(<RemoteControlButton sessionId="sess-3" />);
      });
      act(() => {
        container.querySelector<HTMLButtonElement>("[data-remote-control]")!.click();
      });
      expect(
        document.querySelector("[data-remote-control-qr-fallback]")?.textContent,
      ).toContain("Could not draw the code");
      expect(
        document.querySelector("[data-remote-control-link]"),
      ).not.toBeNull();
      expect(document.body.textContent).toContain("https://example.com/rc");
    } finally {
      spy.mockRestore();
    }
  });
});