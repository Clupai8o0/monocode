import { seeded } from "../poker/seeded";
import { chooseMove, type SearchRequest, type SearchResult } from "./chessAi";

/** A turn owns its worker, so hiding one table can stop even a running search. */
export function askEngine(request: SearchRequest, reply: (result: SearchResult) => void) {
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  function fallback() {
    worker?.terminate();
    worker = undefined;
    timer = setTimeout(() => {
      if (!stopped) {
        reply(chooseMove(request, seeded(request.seed)));
      }
    }, 0);
  }

  try {
    worker = new Worker(new URL("./chessEngine.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<{ result: SearchResult }>) => {
      if (!stopped && worker) {
        worker.terminate();
        worker = undefined;
        reply(event.data.result);
      }
    };
    worker.onerror = () => {
      if (!stopped && worker) {
        fallback();
      }
    };
    worker.postMessage({ request });
  } catch {
    fallback();
  }

  return () => {
    stopped = true;
    worker?.terminate();
    clearTimeout(timer);
  };
}
