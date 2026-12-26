/** The `connect` and `relay` commands. They ask the running engine, which owns
 * the connection and makes the codes. */
import QRCode from "qrcode";
import { askHost } from "../lifecycle";
import { PHONE_RIGHTS, type HostDevice, type PhoneRight } from "../store";
import { saveRelayConfig } from "./config";
import type { RelayLink, RelayStatus } from "./link";

type Running = Parameters<typeof askHost>[0];
type Code = { link: string; secret: string; expiresAt: number };

export function parseRights(value: string): PhoneRight[] {
  const names = value.split(",").map((name) => name.trim()).filter((name) => name && name !== "read");
  const unknown = names.find((name) => !PHONE_RIGHTS.includes(name as PhoneRight));
  if (unknown) throw new Error(`Unknown right "${unknown}"; use read, ${PHONE_RIGHTS.join(", ")}`);
  // Changing a file you can't open makes no sense in the app, and a terminal can do all of it anyway.
  return PHONE_RIGHTS.filter((right) => names.includes(right) ||
    (right !== "clients" && names.includes("full")) || (right === "files" && names.includes("edit")));
}

/** The engine's side of the commands below. */
export function answerRelayCommand(link: RelayLink, used: (secret: string) => HostDevice | null | undefined, body: Record<string, unknown>): unknown {
  switch (body.action) {
    case "relay.status":
      return link.status();
    case "relay.reload":
      link.reload();
      return link.status();
    case "relay.code":
      return link.code(parseRights(String(body.allow ?? "")));
    case "relay.used": {
      const phone = used(String(body.secret));
      // false: the code is gone. An undefined result would be lost on the way.
      return phone === undefined ? false : phone;
    }
    default:
      return undefined;
  }
}

async function ask<T>(state: Running, body: { action: string } & Record<string, unknown>): Promise<T> {
  const answer = JSON.parse(await askHost(state, body)) as { result?: T; error?: string };
  // An engine from before phones answers "{}".
  if (answer.error || !("result" in answer)) throw new Error(answer.error ?? "Update and restart the host first");
  return answer.result as T;
}

function describe(status: RelayStatus): string {
  if (status.state === "off") return status.error ?? "Phones are off. Run: connect --relay <address>";
  return status.state === "connected"
    ? `Connected to ${status.relay} as "${status.name}", ${status.phones.length} phone(s) online`
    : `Connecting to ${status.relay}${status.error ? `: ${status.error}` : ""}`;
}

export async function runConnect(
  state: Running,
  directory: string,
  options: { relay?: string; join?: string; name?: string; allow: string; json: boolean },
): Promise<void> {
  parseRights(options.allow);
  saveRelayConfig(directory, { relay: options.relay, join: options.join, name: options.name, off: false });
  const code = await ask<Code>(state, { action: "relay.code", allow: options.allow });
  if (options.json) {
    console.log(JSON.stringify({ link: code.link, expiresAt: code.expiresAt }));
    return;
  }
  console.log(await QRCode.toString(code.link, { type: "terminal", small: true, errorCorrectionLevel: "L" }));
  console.log(`Scan it with the phone's camera, or open this link on the phone:\n${code.link}\n`);
  console.log(`It works once, until ${new Date(code.expiresAt).toLocaleTimeString()}. Anyone who has it can use this computer's chats.`);
  let shown = "";
  for (;;) {
    // A phone can join in the last second, so this asks once more when time is up.
    const last = Date.now() >= code.expiresAt;
    const phone = await ask<HostDevice | null | false>(state, { action: "relay.used", secret: code.secret });
    // Past its time the code is gone too, and that is reported below.
    if (phone === false && Date.now() < code.expiresAt)
      throw new Error("This code was replaced by a newer one. Run connect again.");
    if (phone) {
      console.log(`Connected: ${phone.name}. It can read${phone.rights?.map((right) => `, ${right}`).join("") ?? ""}. Remove it with: revoke ${phone.id}`);
      return;
    }
    if (last) throw new Error("The code expired. Run connect again for a new one");
    const line = describe(await ask<RelayStatus>(state, { action: "relay.status" }));
    if (line !== shown) console.log(line);
    shown = line;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

export async function runRelay(state: Running | undefined, directory: string, what: string | undefined): Promise<void> {
  if (what === "on" || what === "off") {
    saveRelayConfig(directory, { off: what === "off" });
  } else if (what !== undefined && what !== "status") {
    throw new Error("Use: relay status, relay on, or relay off");
  }
  if (!state) {
    console.log("Host is stopped");
    return;
  }
  console.log(describe(await ask<RelayStatus>(state, { action: what === undefined || what === "status" ? "relay.status" : "relay.reload" })));
}
