import { invoke } from "@tauri-apps/api/core";
import {
  parseOperatorPolicy,
  type OperatorPolicy,
} from "../model/operatorPolicy";

let cache: Promise<OperatorPolicy> | undefined;
const listeners = new Set<() => void>();

export function loadOperatorPolicy(): Promise<OperatorPolicy> {
  if (!cache) {
    const pending = invoke<string | null>("operator_policy_load").then((text) =>
      parseOperatorPolicy(text == null ? null : JSON.parse(text)),
    );
    cache = pending;
    void pending.catch(() => {
      if (cache === pending) {
        cache = undefined;
      }
    });
  }
  return cache;
}

export async function saveOperatorPolicy(
  policy: OperatorPolicy,
): Promise<void> {
  const checked = parseOperatorPolicy(policy);
  await invoke("operator_policy_save", { text: JSON.stringify(checked) });
  cache = Promise.resolve(checked);
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeOperatorPolicy(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
