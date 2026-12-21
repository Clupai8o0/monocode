import { useCallback, useEffect, useRef, useState } from "react";
import { AGENTS as pokerAgents } from "../poker/agents";
import { Avatar as PokerAvatar } from "../poker/kit";
import { AVATARS } from "../poker/sprites";
import { Sprite, reducedMotion } from "../table/kit";
import { AGENTS, AGENT_IDS, pickLine, type AgentId, type ChatterEvent } from "./agents";
import { MUSE } from "./sprites";

/** Swaps between two frames while something's happening. */
function useFrame(active: boolean) {
  const [frame, setFrame] = useState(false);
  useEffect(() => {
    if (!active || reducedMotion()) {
      setFrame(false);
      return;
    }
    const timer = setInterval(() => setFrame((value) => !value), 240);
    return () => clearInterval(timer);
  }, [active]);
  return frame;
}

export function Avatar({ id, lively = false, scale = 2 }: {
  id: AgentId;
  lively?: boolean;
  scale?: number;
}) {
  const frame = useFrame(lively);
  if (scale === 2 && id !== "muse" && !lively) {
    return <PokerAvatar id={id} />;
  }
  const frames = id === "muse" ? MUSE : AVATARS[id];
  const color = id === "muse" ? "#a860f0" : pokerAgents[id].color;
  return (
    <span className={`inline-flex ${lively ? "table-hop" : ""}`} style={{ color }}>
      <Sprite rows={frame ? frames.talk : frames.rest} scale={scale} />
    </span>
  );
}

export function Bubble({ text, className = "" }: { text: string; className?: string }) {
  return (
    <span
      key={text}
      className={`table-bubble pointer-events-none block w-max max-w-[150px] px-2 py-1 font-mono text-[10px] leading-[13px] text-content/90 ${className}`}
    >
      {text}
    </span>
  );
}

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

export function ThinkingLabel({ id }: { id: AgentId }) {
  const [count, setCount] = useState(180);
  useEffect(() => {
    const timer = setInterval(() => {
      setCount((value) => value + 40 + Math.floor(Math.random() * 90));
    }, 60);
    return () => clearInterval(timer);
  }, [id]);
  return (
    <span data-table-thinking={id} className="tabular-nums">
      {AGENTS[id].name} · thinking · {count < 1000 ? count : `${Math.round(count / 100) / 10}k`} tokens
    </span>
  );
}

export function SeatPicker({ picked, onChange }: { picked: AgentId; onChange: (id: AgentId) => void }) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Next opponent">
      {AGENT_IDS.map(id => (
        <button key={id} type="button" aria-pressed={picked === id} aria-label={AGENTS[id].name}
          data-seat-pick={id} title={AGENTS[id].name} onClick={() => onChange(id)}
          className="table-button grid size-6 cursor-pointer place-items-center rounded-sm opacity-50 hover:opacity-80 aria-pressed:bg-content/10 aria-pressed:opacity-100">
          <Avatar id={id} />
        </button>
      ))}
    </div>
  );
}
