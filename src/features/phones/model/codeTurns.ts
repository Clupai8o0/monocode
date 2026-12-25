/** Each new code of a computer stops the one before it, so everything that makes codes takes turns per computer. */
const turns = new Map<string, Promise<void>>();
const showing = new Map<string, number>();

export function inTurn(machineId: string, work: () => Promise<unknown>) {
  const done = (turns.get(machineId) ?? Promise.resolve()).then(work).then(() => {});
  turns.set(machineId, done.catch(() => {}));
  return done;
}

/** A dialog shows this computer's code until the returned function is called. */
export function showsCode(machineId: string) {
  showing.set(machineId, (showing.get(machineId) ?? 0) + 1);
  return () => {
    showing.set(machineId, showing.get(machineId)! - 1);
  };
}

export const codeShown = (machineId: string) => (showing.get(machineId) ?? 0) > 0;
