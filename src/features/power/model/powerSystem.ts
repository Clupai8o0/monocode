import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { setSystemLowPower } from "./powerMode";

/** Ask Rust for the current Low Power Mode and listen for changes. Call once at app start. Returns a disposer. */
export async function startPowerSystemWatch(): Promise<() => void> {
  let unlisten: (() => void) | undefined;
  let heard = false;

  // Listen first, so a change while the first read is in flight is not lost.
  try {
    unlisten = await listen<boolean>("power://low-power-mode", (event) => {
      heard = true;
      setSystemLowPower(event.payload, "system");
    });
  } catch (error) {
    console.warn("[power] could not listen for system low power mode", error);
  }

  try {
    const initial = await invoke<boolean>("power_low_power_mode");
    if (!heard) {
      setSystemLowPower(initial, "system:start");
    }
  } catch (error) {
    console.warn("[power] could not read system low power mode", error);
  }

  return () => {
    unlisten?.();
  };
}