import { useCallback, useEffect, useRef, useState } from "react";
import { Avatar } from "../table/kit";
import { AGENTS, AGENT_IDS, pickLine, type AgentId, type ChatterEvent } from "../table/agents";

export function useChatter(active: boolean, random: () => number) {
  const [bubble, setBubble] = useState<{ id: AgentId; text: string } | null>(null);
  const last = useRef<Partial<Record<AgentId, string>>>({});
  const paused = useRef<{ bubble: typeof bubble; remaining: number } | null>(null);

  const say = useCallback((id: AgentId, event: ChatterEvent, chance = 1) => {
    if (chance < 1 && random() > chance) {
      return;
    }
    const text = pickLine(AGENTS[id], event, random, last.current[id]);
    last.current[id] = text;
    setBubble({ id, text });
  }, [random]);

  useEffect(() => {
    if (!active || !bubble) {
      return;
    }
    const started = performance.now();
    const delay = paused.current?.bubble === bubble ? paused.current.remaining : 2800;
    const timer = setTimeout(() => setBubble(null), delay);
    return () => {
      clearTimeout(timer);
      paused.current = { bubble, remaining: Math.max(0, delay - (performance.now() - started)) };
    };
  }, [active, bubble]);

  return { bubble, say, setBubble };
}

export function SeatPicker({ picked, onChange }: { picked: AgentId; onChange: (id: AgentId) => void }) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Next opponent">
      {AGENT_IDS.map(id => (
        <button key={id} type="button" aria-pressed={picked === id} aria-label={AGENTS[id].name}
          data-seat-pick={id} title={AGENTS[id].name} onClick={() => onChange(id)}
          className="table-button grid size-6 cursor-pointer place-items-center rounded-sm opacity-50 hover:opacity-80 aria-pressed:bg-content/10 aria-pressed:opacity-100">
          <Avatar id={id} scale={2} />
        </button>
      ))}
    </div>
  );
}
