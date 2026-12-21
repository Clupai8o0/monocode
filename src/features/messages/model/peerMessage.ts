export const PEER_MESSAGE_TYPE = "peer-message";

export type PeerArrival = { name: string; pid?: number; msgId?: string; body: string };
export type PeerCard = { name: string; fromSessionId?: string; at: number; body: string };
export type PeerSend = { to: string; body: string; ok: boolean; error?: string };

function socketPid(from: unknown): number | undefined
{
  const match = typeof from === "string" && /^uds:\/.*\/(\d+)\.sock$/.exec(from);
  return match ? Number(match[1]) || undefined : undefined;
}

function arrival(name: unknown, pid: number | undefined, body: unknown, msgId?: unknown): PeerArrival | null
{
  if (typeof body !== "string" || !body.trim()) {
    return null;
  }
  return {
    name: (typeof name === "string" && name.trim()) || (pid ? "pid " + pid : "Session"),
    body: body.trim(),
    ...(pid ? { pid } : {}),
    ...(typeof msgId === "string" ? { msgId } : {}),
  };
}

export function parsePeerRecord(rec: Record<string, unknown>): PeerArrival | null
{
  if (rec.type !== "user" || rec.parent_tool_use_id != null) {
    return null;
  }
  if (rec.origin != null) {
    const origin = rec.origin as Record<string, unknown>;
    if (origin.kind !== "peer") {
      return null;
    }
    const pid = origin.verifiedPeerPid;
    return arrival(origin.name, typeof pid === "number" && pid > 0 ? pid : socketPid(origin.from),
      origin.body, origin.msg_id);
  }
  const content = (rec.message as { content?: unknown } | undefined)?.content;
  const text = Array.isArray(content)
    ? content.filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text).join("\n")
    : content;
  if (typeof text !== "string") {
    return null;
  }
  const match = /<cross-session-message(\s(?:[^"'>]|"[^"]*"|'[^']*')*)?>([\s\S]*?)<\/cross-session-message>/.exec(text);
  if (!match) {
    return null;
  }
  const attrs = Object.fromEntries(
    Array.from((match[1] ?? "").matchAll(/\s(from|from-name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/g),
      ([, key, double, single, bare]) => [key, double ?? single ?? bare]),
  );
  return arrival(attrs["from-name"], socketPid(attrs.from), match[2]);
}

function escapeText(value: string): string
{
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function unescapeText(value: string): string
{
  return value.replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
}

export function peerBlockText(card: PeerCard): string
{
  const id = card.fromSessionId === undefined ? "" : ` from-session-id="${escapeText(card.fromSessionId)}"`;
  return `<cross-session-message from-name="${escapeText(card.name)}"${id} at="${card.at}">${escapeText(card.body)}</cross-session-message>`;
}

export function parsePeerBlock(text: string): PeerCard | null
{
  const match = /^<cross-session-message from-name="([^"]*)"(?: from-session-id="([^"]*)")? at="([^"]+)">([\s\S]*)<\/cross-session-message>$/.exec(text);
  if (!match || !Number.isFinite(Number(match[3]))) {
    return null;
  }
  return {
    name: unescapeText(match[1]),
    ...(match[2] !== undefined ? { fromSessionId: unescapeText(match[2]) } : {}),
    at: Number(match[3]),
    body: unescapeText(match[4]),
  };
}

export function peerSendFromTool(
  name: string, input: Record<string, unknown>, resultText: string, isError: boolean,
): PeerSend | null
{
  const to = input.to ?? input.recipient;
  const message = input.message ?? input.content;
  if (!/(?:^|:|__)SendMessage$/.test(name) || typeof to !== "string" || !to.trim()
    || typeof message !== "string" || !message.trim() || input.recipient_kind === "agent"
    || /^a[0-9a-f]{6,}$|^agent-/.test(to) || /^(Resuming agent|Message queued for delivery to)/.test(resultText)) {
    return null;
  }
  let result: Record<string, unknown> | undefined;
  try {
    result = JSON.parse(resultText);
  } catch {
    // Claude also returns plain text and wrapped tool errors.
  }
  const body = message.trim();
  if (!isError && result?.success !== false) {
    return { to, body, ok: true };
  }
  const detail = [result?.message, result?.error].find((value) => typeof value === "string")
    ?? resultText.trim().replace(/^<tool_use_error>|<\/tool_use_error>$/g, "").trim();
  return { to, body, ok: false, error: detail.slice(0, 200) };
}
