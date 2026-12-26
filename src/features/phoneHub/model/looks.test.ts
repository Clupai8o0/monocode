// @vitest-environment happy-dom
import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { projectMascot } from "../../projects/model/projectMascots";
import {
  notifyTabGroupLogosChanged, saveTabGroupColor, saveTabGroupCustomColor, saveTabGroupLabel,
  saveTabGroupLogo, saveTabGroupMascot,
} from "../../workspace/model/tabGroups";
import { createLooks } from "./looks";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => "asset:" + path }));

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("uses path overrides and the rail's folder-name seeds, with the top left bit first", () => {
  saveTabGroupLabel("/a/shop", " Market ");
  saveTabGroupCustomColor("/a/shop", "#ABC123");
  saveTabGroupMascot("/a/shop", "cat");
  saveTabGroupColor("/b/shop", 0);
  saveTabGroupLabel("/c/shop", "x".repeat(513));
  const { looks } = createLooks(vi.fn())(["/a/shop/", "/b/shop", "/c/shop", "/d/shop"]);
  expect(looks[0]).toEqual({ cwd: "/a/shop/", name: "Market", color: "#abc123", sprite: "4266ffbdffe77e24" });
  expect(looks[1].color).toBe("#8b949c");
  expect(looks[2].color).toMatch(/^#[0-9a-f]{6}$/);
  expect(looks[2].color).toBe(looks[3].color);
  const bits = projectMascot("shop").rest.join("").replaceAll(".", "0").replaceAll("#", "1");
  expect(looks[2].sprite).toBe(BigInt("0b" + bits).toString(16).padStart(16, "0"));
  expect(looks[2].name).toBeUndefined();
});

function canvas(width: number, height: number) {
  vi.stubGlobal("Image", class {
    naturalWidth = width;
    naturalHeight = height;
    async decode() {}
  });
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as CanvasRenderingContext2D);
  const png = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,YWJj");
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  vi.spyOn(URL, "revokeObjectURL");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("<svg/>")));
  return { drawImage, png };
}

it("draws a shared file once, without blocking, shrinking oversize PNGs and hashing the final bytes", async () => {
  const { drawImage, png } = canvas(800, 400);
  const large = "data:image/png;base64," + btoa("a".repeat(65537));
  png.mockReturnValueOnce(large).mockReturnValueOnce(large);
  for (const path of ["/a", "/b"]) saveTabGroupLogo(path, "/logo");
  const changed = vi.fn();
  const build = createLooks(changed);
  expect(build(["/a", "/b"]).looks[0].icon).toBeUndefined();
  expect(build(["/a"]).icons.size).toBe(0);
  await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^asset:\/logo\?v=/));
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:test");
  expect(drawImage.mock.calls.map(args => args.slice(-2))).toEqual([[128, 64], [96, 48], [64, 32]]);
  const hash = createHash("sha256").update("abc").digest("hex");
  const ready = build(["/a", "/b"]);
  expect(ready.looks.map(item => item.icon)).toEqual([hash, hash]);
  expect(ready.icons.get(hash)).toBe("YWJj");
  expect(build([]).icons.size).toBe(0);
});

it("logs a failure just once and retries a sizeless SVG after a logo change", async () => {
  const { drawImage } = canvas(0, 0);
  vi.mocked(fetch).mockRejectedValueOnce(new Error("unreadable"));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  saveTabGroupLogo("/a", "/logo.svg");
  const changed = vi.fn();
  const build = createLooks(changed);
  build(["/a"]);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
  expect(build(["/a"]).looks[0].icon).toBeUndefined();
  expect(fetch).toHaveBeenCalledOnce();
  notifyTabGroupLogosChanged();
  build(["/a"]);
  await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(drawImage.mock.calls[0].slice(-2)).toEqual([128, 128]);
  expect(build(["/a"]).looks[0].icon).toMatch(/^[a-f0-9]{64}$/);
});
