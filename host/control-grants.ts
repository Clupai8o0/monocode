import { randomBytes } from "node:crypto";

export type ControlNamespace = "control" | "app";
export const APP_TURN_INACTIVE = "MonoCode app access is inactive. The CLI works only during an active agent turn, in a project whose Operator switch is on; a sandboxed Codex thread needs /operator once. Retrying this request now will not enable access.";
export const CONTROL_ENV = [
  "MONOCODE_CONTROL_ENDPOINT", "MONOCODE_CONTROL_TOKEN",
  "MONOCODE_APP_ENDPOINT", "MONOCODE_APP_TOKEN",
] as const;

/** Never serialize this object: credentials belong only to this host process. */
export class ControlGrants {
  private sessions = new Map<string, { app: string; control?: string }>();
  private tokens = new Map<string, { sessionId: string; namespace: ControlNamespace }>();

  constructor(private readonly allowed: (id: string, namespace: ControlNamespace) => boolean) {}

  prepare(id: string, lead: boolean): { app: string; control?: string } {
    let grant = this.sessions.get(id);
    if (!grant) {
      grant = { app: randomBytes(32).toString("hex") };
      this.sessions.set(id, grant);
      this.tokens.set(grant.app, { sessionId: id, namespace: "app" });
    }
    if (lead && !grant.control) {
      grant.control = randomBytes(32).toString("hex");
      this.tokens.set(grant.control, { sessionId: id, namespace: "control" });
    }
    return { ...grant };
  }

  resolve(namespace: string, token: string): string {
    if (namespace !== "control" && namespace !== "app") {
      throw new Error("Unknown control namespace");
    }
    const grant = this.tokens.get(token);
    if (!grant || grant.namespace !== namespace) {
      throw new Error("Connection revoked or unauthorized");
    }
    if (!this.allowed(grant.sessionId, namespace)) {
      throw new Error(namespace === "app" ? APP_TURN_INACTIVE : "Connection revoked or unauthorized");
    }
    return grant.sessionId;
  }

  env(id: string, endpoint: string, lead: boolean): NodeJS.ProcessEnv {
    if (!endpoint) {
      return {};
    }
    const grant = this.prepare(id, lead);
    return {
      MONOCODE_APP_ENDPOINT: endpoint,
      MONOCODE_APP_TOKEN: grant.app,
      ...(grant.control ? {
        MONOCODE_CONTROL_ENDPOINT: endpoint,
        MONOCODE_CONTROL_TOKEN: grant.control,
      } : {}),
    };
  }

  revoke(id: string): void {
    const grant = this.sessions.get(id);
    if (grant) {
      this.tokens.delete(grant.app);
      if (grant.control) {
        this.tokens.delete(grant.control);
      }
      this.sessions.delete(id);
    }
  }

  clear(): void {
    this.sessions.clear();
    this.tokens.clear();
  }
}
