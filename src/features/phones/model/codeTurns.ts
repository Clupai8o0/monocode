/** Each new code of a computer stops the one before it, so everything that makes codes takes turns per computer, in all
 * windows of the app together. */
const TURN = "monocode:phone-code:";
const SHOWN = "monocode:phone-code-shown:";
const turns = new Map<string, Promise<void>>();
const showing = new Map<string, number>();

/** Missing in tests and old webviews, which have one window to look after. */
export const windowLocks = () => typeof navigator === "undefined" ? undefined : navigator.locks;

export function inTurn(machineId: string, work: () => Promise<unknown>) {
  const locks = windowLocks();
  const done = (turns.get(machineId) ?? Promise.resolve())
    .then(() => locks ? locks.request(TURN + machineId, work) : work())
    .then(() => {});
  turns.set(machineId, done.catch(() => {}));
  return done;
}

/** A dialog shows this computer's code until the returned function is called. */
export function showsCode(machineId: string) {
  let gone = false;
  let close = () => {};
  showing.set(machineId, (showing.get(machineId) ?? 0) + 1);
  // Held as long as the dialog is open: that is how the other windows see it, and it ends with this window too.
  void windowLocks()?.request(SHOWN + machineId, { mode: "shared" }, () => gone ? undefined : new Promise<void>(resolve => {
    close = resolve;
  }));
  return () => {
    gone = true;
    close();
    showing.set(machineId, showing.get(machineId)! - 1);
  };
}

export async function codeShown(machineId: string) {
  if (showing.get(machineId)) return true;
  const locks = await windowLocks()?.query();
  return !!locks?.held?.some(({ name }) => name === SHOWN + machineId);
}
