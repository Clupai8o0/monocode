import { hslToRgb } from "../../../shared/lib/colorUtils";
import { projectKey, projectName } from "../../../shared/lib/paths";
import type { PublishedLook } from "../../connections/model/protocol";
import { projectLogoSrc } from "../../projects/model/projectLogos";
import { projectMascot } from "../../projects/model/projectMascots";
import {
  loadTabGroupColors, loadTabGroupCustomColors, loadTabGroupLabels, loadTabGroupLogos, loadTabGroupMascots,
  resolveTabGroupColor, resolveTabGroupLabel, resolveTabGroupLogo, resolveTabGroupMascot, tabGroupLogoDisplayRevision,
} from "../../workspace/model/tabGroups";
import { MAX_ICON_BYTES } from "./limits";

const hex = (byte: number) => byte.toString(16).padStart(2, "0");

function colorHex(color: string) {
  if (color.startsWith("#")) return color;
  const [h, s, l] = color.match(/\d+/g)!.map(Number);
  const { r, g, b } = hslToRgb(h, s, l);
  return "#" + [r, g, b].map(hex).join("");
}

async function drawLogo(path: string) {
  const response = await fetch(projectLogoSrc(path)!);
  if (!response.ok) throw new Error("Could not load project logo");
  const url = URL.createObjectURL(await response.blob());
  try {
    const image = new Image(128, 128);
    image.src = url;
    await image.decode();
    // An SVG can have a viewBox but no intrinsic size.
    const width = image.naturalWidth || 128;
    const height = image.naturalHeight || 128;
    const canvas = document.createElement("canvas");
    for (const limit of [128, 96, 64]) {
      const side = Math.min(limit, Math.max(width, height));
      const scale = side / Math.max(width, height);
      const w = width * scale, h = height * scale;
      canvas.width = canvas.height = side;
      canvas.getContext("2d")!.drawImage(image, (side - w) / 2, (side - h) / 2, w, h);
      const data = canvas.toDataURL("image/png").split(",")[1];
      if (!data) throw new Error("Could not encode project logo");
      const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
      if (bytes.length > MAX_ICON_BYTES) continue;
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      return { icon: Array.from(new Uint8Array(hash), hex).join(""), data };
    }
    throw new Error("Project logo is too large");
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function createLooks(changed: () => void) {
  type Logo = { icon: string; data: string };
  let revision = tabGroupLogoDisplayRevision();
  // A null entry is still loading or failed this revision.
  const cache = new Map<string, Logo | null>();
  return (paths: string[]) => {
    const current = tabGroupLogoDisplayRevision();
    if (current !== revision) {
      revision = current;
      cache.clear();
    }
    const colors = loadTabGroupColors(), custom = loadTabGroupCustomColors();
    const labels = loadTabGroupLabels(), mascots = loadTabGroupMascots(), logos = loadTabGroupLogos();
    const icons = new Map<string, string>();
    const looks = paths.map((cwd): PublishedLook => {
      const key = projectKey(cwd), seed = projectName(cwd);
      const name = resolveTabGroupLabel(key, labels, "");
      const color = colorHex(resolveTabGroupColor(key, colors, custom, seed));
      const mascot = projectMascot(seed, resolveTabGroupMascot(key, mascots));
      const sprite = mascot.rest.map(row => hex(parseInt(row.replace(/\./g, "0").replace(/#/g, "1"), 2))).join("");
      const path = resolveTabGroupLogo(key, logos);
      if (path && !cache.has(path)) {
        cache.set(path, null);
        void drawLogo(path).then(logo => {
          if (current !== tabGroupLogoDisplayRevision()) return;
          cache.set(path, logo);
          changed();
        }).catch(error => console.warn("[phoneHub] Skipping project logo", path, error));
      }
      const logo = path && cache.get(path);
      if (logo) icons.set(logo.icon, logo.data);
      return { cwd, color, sprite, ...(name && name.length <= 512 && { name }), ...(logo && { icon: logo.icon }) };
    });
    return { looks, icons };
  };
}
