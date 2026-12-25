/**
 * A queued follow-up stays in the saved queue until the agent confirms it.
 * If the app quits in between, the agent may already have it, so a restart
 * must not send it again by itself. This marks the one message being handed
 * over; storage is written at once, so the mark survives the quit.
 */
const KEY = "monocode.queue.steering.v1";

function read(): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    const marks: Record<string, string> = {};
    for (const [sessionId, messageId] of Object.entries(saved)) {
      if (typeof messageId === "string") marks[sessionId] = messageId;
    }
    return marks;
  } catch {
    return {};
  }
}

function write(marks: Record<string, string>) {
  try {
    localStorage.setItem(KEY, JSON.stringify(marks));
  } catch {
    // Without storage a restart falls back to sending the queue as saved.
  }
}

export function markSteering(sessionId: string, messageId: string): void {
  write({ ...read(), [sessionId]: messageId });
}

export function clearSteering(sessionId: string): void {
  const marks = read();
  if (!(sessionId in marks)) return;
  delete marks[sessionId];
  write(marks);
}

/** The message that was being handed to the agent when the app last saved. */
export function steeringMessage(sessionId: string): string | undefined {
  return read()[sessionId];
}
