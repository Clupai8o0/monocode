import { describe, expect, it } from "vitest";
import {
  operatorModelRoles,
  parseOperatorPolicy,
  withProjectRule,
} from "./operatorPolicy";

describe("Operator policy keeps the slot 8b model table", () => {
  it("round-trips only global usage settings and repairs bad fields", () => {
    const policy = parseOperatorPolicy({
      routing: { reserve: {}, burn: { hours: 999 }, pace: false },
      projects: { "/p": { client: true, routing: { pace: true } } },
    });
    expect(policy.routing).toEqual({
      reserve: {}, burn: { enabled: true, hours: 336, minLeft: 10 }, pace: false,
    });
    expect(policy.projects["/p"]).toEqual({ client: true });
    expect(parseOperatorPolicy(JSON.parse(JSON.stringify(policy)))).toEqual(policy);
  });

  it("keeps global and per-project lists and drops bad rows only", () => {
    const policy = parseOperatorPolicy({
      version: 1,
      models: {
        frontend: [
          { harness: "codex", model: "gpt-6", weight: 90 },
          { harness: "nope", model: "x", weight: 10 },
        ],
      },
      projects: {
        "/p": {
          client: true,
          models: { reviewer: [{ harness: "claude", model: "claude:opus", weight: 70 }] },
        },
      },
    });
    expect(policy.models).toEqual({
      frontend: [{ harness: "codex", model: "gpt-6", weight: 90 }],
    });
    expect(operatorModelRoles(policy, "/p")).toEqual({
      global: policy.models,
      project: { reviewer: [{ harness: "claude", model: "claude:opus", weight: 70 }] },
    });
    // A round trip through JSON (the Rust file) keeps everything.
    expect(parseOperatorPolicy(JSON.parse(JSON.stringify(policy)))).toEqual(policy);
  });

  it("a garbage models field never empties the policy", () => {
    const policy = parseOperatorPolicy({
      version: 1,
      clientFolders: ["/c"],
      models: "garbage",
      projects: { "/p": { client: true, models: 7 } },
    });
    expect(policy.clientFolders).toEqual(["/c"]);
    expect(policy.models).toBeUndefined();
    expect(policy.projects["/p"]).toEqual({ client: true });
  });

  it("withProjectRule sets and clears a project's models", () => {
    const base = parseOperatorPolicy({ version: 1 });
    const set = withProjectRule(base, "/p", {
      models: { tests: [{ harness: "claude", model: "claude:haiku", weight: 50 }] },
    });
    expect(set.projects["/p"].models?.tests?.[0].model).toBe("claude:haiku");
    expect(withProjectRule(set, "/p", { models: undefined }).projects["/p"]).toBeUndefined();
  });
});
