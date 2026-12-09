import { isMonoSession } from "../../monos/model/mono";
import { isHabitRun } from "../../monos/model/monoHabits";

export function effortAutoFor(sessionId: string, ephemeral?: boolean): boolean {
  return !ephemeral && !isMonoSession(sessionId) && !isHabitRun(sessionId);
}
