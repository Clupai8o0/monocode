import type { ComponentType, ReactNode } from "react";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { useRemoteMachines } from "../../connections/model/connections";
import { configureSync, syncNow, useSyncStatus } from "../model/scheduler";

type Controls = {
  Row: ComponentType<{ label: ReactNode; description?: string; children?: ReactNode }>;
  Toggle: ComponentType<{ label: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }>;
  Select: ComponentType<{
    label: string;
    value: string;
    options: { value: string; label: string }[];
    onChange: (id: string) => void;
  }>;
};

export function SyncSettings({ Row, Toggle, Select }: Controls) {
  const { machines, loaded } = useRemoteMachines();
  const { enabled, machineId, busy, lastSynced, error } = useSyncStatus();
  const paired = machines.find(machine => machine.id === machineId);
  const options = machines.map(machine => ({ value: machine.id, label: machine.name }));
  if (!paired) options.unshift({ value: "", label: "Choose a machine" });

  return (
    <>
      <Row label="Hub machine" description={machines.length
        ? "Choose the same always-on machine on each desktop."
        : loaded ? "Pair a machine in Connections first." : "Looking for paired machines…"}>
        {machines.length > 0 && (
          <Select label="Hub machine" value={paired?.id ?? ""} options={options}
            onChange={id => { if (id !== machineId) configureSync(id, false); }} />
        )}
      </Row>
      <Row label={enabled ? "Sync is on" : "Sync is off"}
        description={enabled ? "Checks when you open or return to MonoCode. Saves changes automatically." : undefined}>
        <Toggle label="Sync" on={enabled} disabled={!paired && !enabled}
          onChange={on => configureSync(machineId, on)} />
      </Row>
      <Row label={<span role="status">{lastSynced
        ? "Last synced " + new Date(lastSynced).toLocaleString()
        : "Last synced — never"}</span>}
        description={loaded && machineId && !paired ? "The selected hub is no longer paired." : undefined}>
        <SecondaryButton disabled={!enabled || !paired || busy} onClick={syncNow}>
          {busy ? "Syncing…" : "Sync now"}
        </SecondaryButton>
      </Row>
      {error && <p role="alert" className="px-4 py-3 text-xs text-red-400">{error}</p>}
    </>
  );
}
