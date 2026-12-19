import { useState } from "react";
import { IS_MAC } from "../../../platform/tauri/platform";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { LOCAL_ENGINE_MACHINE_ID } from "../../connections/model/localEngine";
import type { RemoteMachine } from "../../connections/model/protocol";
import { configurePhoneHub, useHubStatus, usePhoneHubConfig } from "../model/settings";

const label = "Show this Mac's chats on the phone";

export function PhoneHubSettings({ machines, loaded }: { machines: RemoteMachine[]; loaded: boolean }) {
  const { machineId, enabled } = usePhoneHubConfig();
  const { lastSent, count, error } = useHubStatus();
  const [saveError, setSaveError] = useState("");
  if (!IS_MAC) return null;
  const paired = machines.filter(machine => machine.id !== LOCAL_ENGINE_MACHINE_ID);
  const selected = paired.find(machine => machine.id === machineId)
    ?? (!machineId && paired.length === 1 ? paired[0] : undefined);
  const configure = (id: string, on: boolean) => {
    try {
      configurePhoneHub(id, on);
      setSaveError("");
    } catch (reason) {
      console.warn("[phoneHub] Could not save phone settings", reason);
      setSaveError("Couldn’t save the change on this Mac. Check available storage.");
    }
  };
  const sent = lastSent && new Date(lastSent).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const status = !loaded ? "Looking for paired machines…"
    : machineId && !selected ? "The selected machine is no longer paired."
    : !paired.length ? "Pair a remote machine first."
    : !enabled ? "Off"
    : sent ? `Last sent ${sent} · ${count} ${count === 1 ? "chat" : "chats"}`
    : "Sending chats…";
  const problem = saveError || (enabled && selected && error);
  return (
    <section className="flex flex-col gap-3" aria-label="Phone">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold text-content">{label}</h2>
          <p className="mt-1 text-[12px] leading-relaxed text-content/45">
            Share recent chats through the machine paired with your phone.
            Client projects stay on this Mac.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-label={label}
          aria-checked={enabled}
          disabled={!enabled && !selected}
          onClick={() => configure(selected?.id ?? machineId, !enabled)}
          className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-40 ${
            enabled ? "bg-accent" : "bg-content/20"
          }`}
        >
          <span className={`absolute top-0.5 size-4 rounded-full bg-white transition-[left] ${
            enabled ? "left-4.5" : "left-0.5"
          }`} />
        </button>
      </div>
      {paired.length > 0 && (
        <div className="flex items-center justify-between gap-4 text-[13px]">
          Phone hub
          <SearchableSelect
            label="Phone hub"
            variant="row"
            searchable={false}
            placeholder="Choose a machine"
            value={selected?.id ?? ""}
            options={paired.map(machine => ({ value: machine.id, label: machine.name }))}
            onChange={id => { if (id !== machineId) configure(id, false); }}
          />
        </div>
      )}
      <p role="status" className={`text-[12px] ${problem ? "text-red-400" : "text-content/50"}`}>
        {problem || status}
      </p>
    </section>
  );
}
