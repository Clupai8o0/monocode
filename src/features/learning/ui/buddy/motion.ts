import { useEffect, useState, type RefObject } from "react";
import type { Gaze } from "./face";

const rest = { x: 0, y: 0 };
const glances = [
  { x: 0.55, y: -0.2 }, { x: -0.35, y: 0.1 }, { x: 0.75, y: -0.35 },
  rest, { x: -0.6, y: -0.25 }, { x: 0.25, y: 0.15 },
];

export function useReducedMotion()
{
  const [media] = useState(() => typeof window === "undefined"
    ? undefined : window.matchMedia?.("(prefers-reduced-motion: reduce)"));
  const [reduced, setReduced] = useState(media?.matches ?? false);
  useEffect(() => {
    if (!media) {
      return;
    }
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, [media]);
  return reduced;
}

function clamp(value: number)
{
  return Math.max(-1, Math.min(1, value));
}

export function useGaze(ref: RefObject<HTMLSpanElement | null>, still: boolean, pixel: boolean)
{
  const [gaze, setGaze] = useState(rest);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);

  useEffect(() => {
    if (still || !visible) {
      return;
    }
    let current = rest;
    let next = 0;
    let timer: number;
    let frame: number;
    const look = (target: Gaze) => {
      current = target;
      setGaze(target);
    };

    function glance()
    {
      const start = performance.now();
      const from = current;
      const to = glances[next++ % glances.length];
      function move(now: number)
      {
        const t = Math.max(0, Math.min(1, (now - start) / 300));
        const u = t * t * (3 - 2 * t);
        look({ x: from.x + (to.x - from.x) * u, y: from.y + (to.y - from.y) * u });
        if (t < 1) {
          frame = requestAnimationFrame(move);
        }
      }
      if (pixel) {
        look(to);
      } else {
        frame = requestAnimationFrame(move);
      }
      timer = window.setTimeout(glance, 1600);
    }

    function follow({ clientX, clientY }: PointerEvent)
    {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const box = ref.current?.getBoundingClientRect();
        if (box) {
          look({
            x: clamp((clientX - box.left - box.width / 2) / 420),
            y: clamp((clientY - box.bottom + box.width * 0.4) / 420),
          });
        }
      });
      timer = window.setTimeout(glance, 3500);
    }

    glance();
    window.addEventListener("pointermove", follow, { passive: true });
    return () => {
      window.removeEventListener("pointermove", follow);
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [ref, still, pixel, visible]);
  return still ? rest : gaze;
}
