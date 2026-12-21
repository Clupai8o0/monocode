import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { useOperatorPolicy } from "../../agent-app/hooks/useOperatorPolicy";
import { operatorProject, operatorProjectClient } from "../../agent-app/model/operatorPolicy";
import { isClientPath } from "../../sync/model/projectKeys";

const canonical = (path: string) =>
  invoke<string>("operator_path_canonical", { path }).catch(() => path);

/**
 * Is this folder a client project, at its real location too? A symlinked client
 * folder must not show in personal feeds. Each folder is resolved once; until
 * then it counts as client, so nothing leaks while the answer is on its way.
 * Null until the policy has loaded.
 */
export function useClientCheck(paths: readonly string[]): ((path: string) => boolean) | null
{
  const { policy, error } = useOperatorPolicy();
  const [real, setReal] = useState<{ policy: unknown; known: ReadonlyMap<string, boolean> }>(
    { policy: null, known: new Map() });
  const known = real.policy === policy ? real.known : undefined;
  const missing = useMemo(() => [...new Set(paths)].filter((path) => !known?.has(path)).sort(),
    [paths, known]);
  const missingKey = missing.join("\n");

  useEffect(() => {
    if (!policy || error || missing.length === 0) {
      return;
    }
    let live = true;
    void Promise.all(missing.map(async (path) => {
      const [client, resolved] = await Promise.all([
        operatorProjectClient(policy, path, canonical).catch(() => true),
        canonical(path),
      ]);
      return [path, client || isClientPath(resolved)] as const;
    })).then((answers) => {
      if (!live) {
        return;
      }
      setReal((current) => {
        const base = current.policy === policy ? current.known : new Map<string, boolean>();
        return { policy, known: new Map([...base, ...answers]) };
      });
    });
    return () => {
      live = false;
    };
    // missingKey stands for missing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [policy, error, missingKey]);

  return useMemo(() => {
    if (!policy || error) {
      return null;
    }
    return (path: string) =>
      isClientPath(path) || operatorProject(policy, path).client || (known?.get(path) ?? true);
  }, [policy, error, known]);
}
