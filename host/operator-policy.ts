import { readFileSync, statSync } from "node:fs";
import { EMPTY_OPERATOR_POLICY, operatorProject, parseOperatorPolicy, type OperatorPolicy } from "../src/features/agent-app/model/operatorPolicy";
import { pathKey } from "../src/shared/lib/paths";
import type { HostSession } from "../src/features/connections/model/protocol";
import type { HostStore } from "./store";

/** A separately registered checkout retains its own project/policy boundary. */
export function operatorSessionProject(store: HostStore, value: HostSession, policy = EMPTY_OPERATOR_POLICY) {
  const registered = store.projects().find((project) => pathKey(project.cwd) === pathKey(value.session.cwd));
  const own = registered ?? store.project(value.projectId);
  const checkout = operatorProject(policy, value.session.cwd);
  if (!registered && ((!checkout.operator) || (checkout.client && !operatorProject(policy, own.cwd).client))) {
    return { ...own, cwd: value.session.cwd, name: checkout.name };
  }
  return own;
}

/** Re-check metadata for each call; a bad replacement never keeps a stale allow. */
export class HostOperatorPolicy {
  private stamp?: string;
  private value: OperatorPolicy = EMPTY_OPERATOR_POLICY;
  private error?: Error;

  constructor(private readonly path?: string) {}

  read(): OperatorPolicy {
    if (!this.path) {
      return EMPTY_OPERATOR_POLICY;
    }
    try {
      const stat = statSync(this.path, { bigint: true });
      const stamp = `${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}:${stat.size}`;
      if (stamp !== this.stamp) {
        this.stamp = stamp;
        this.error = undefined;
        try {
          this.value = parseOperatorPolicy(JSON.parse(readFileSync(this.path, "utf8")));
        } catch (error) {
          this.error = new Error(`Could not read Operator policy: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch (error) {
      this.stamp = undefined;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.error = undefined;
        this.value = EMPTY_OPERATOR_POLICY;
      } else {
        this.error = new Error(`Could not read Operator policy: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (this.error) {
      throw this.error;
    }
    return this.value;
  }
}
