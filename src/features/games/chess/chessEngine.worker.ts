import { seeded } from "../poker/seeded";
import { chooseMove, type SearchRequest } from "./chessAi";

/** Fork: the chess engine, off the main thread so the panel stays smooth. */
self.onmessage = (event: MessageEvent<{ request: SearchRequest }>) => {
  const { request } = event.data;
  self.postMessage({ result: chooseMove(request, seeded(request.seed)) });
};
