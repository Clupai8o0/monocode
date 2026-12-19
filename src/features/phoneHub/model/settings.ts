import { useMemo, useSyncExternalStore } from "react";
import { LOCAL_ENGINE_MACHINE_ID } from "../../connections/model/localEngine";
import type { HubStatus } from "./publisher";

type Config = { enabled: boolean; machineId: string; nodeId: string };
const KEY = "monocode.phoneHub.v1";
const CHANGE = "monocode:phone-hub";
const STATUS = "monocode:phone-hub-status";
const off: Config = { enabled: false, machineId: "", nodeId: "" };
let status: HubStatus = {};

function stored() {
  try {
    return localStorage.getItem(KEY);
  } catch (error) {
    console.warn("[phoneHub] Could not read settings", error);
    return null;
  }
}

function parse(raw: string | null): Config {
  if (!raw) return off;
  try {
    const value = JSON.parse(raw);
    if (typeof value?.nodeId === "string" && value.nodeId &&
      typeof value.machineId === "string" && value.machineId && value.machineId !== LOCAL_ENGINE_MACHINE_ID) {
      return { nodeId: value.nodeId, machineId: value.machineId, enabled: value.enabled === true };
    }
  } catch (error) {
    console.warn("[phoneHub] Invalid stored settings", error);
  }
  return off;
}

function subscribe(listener: () => void) {
  window.addEventListener(CHANGE, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(CHANGE, listener);
    window.removeEventListener("storage", listener);
  };
}

export function usePhoneHubConfig() {
  const raw = useSyncExternalStore(subscribe, stored);
  return useMemo(() => parse(raw), [raw]);
}

export function configurePhoneHub(machineId: string, enabled: boolean) {
  if (!machineId || machineId === LOCAL_ENGINE_MACHINE_ID) return;
  const nodeId = parse(stored()).nodeId || crypto.randomUUID();
  localStorage.setItem(KEY, JSON.stringify({ nodeId, machineId, enabled }));
  updateHubStatus({});
  window.dispatchEvent(new Event(CHANGE));
}

export function updateHubStatus(next: HubStatus) {
  status = next;
  window.dispatchEvent(new Event(STATUS));
}

function subscribeStatus(listener: () => void) {
  window.addEventListener(STATUS, listener);
  return () => window.removeEventListener(STATUS, listener);
}

export function useHubStatus() {
  return useSyncExternalStore(subscribeStatus, () => status);
}
