import { describe, expect, it } from "vitest";
import { buildRunModelRoles } from "../../orchestration/model/runModelRoles";
import { windowModelAvailability } from "../../orchestration/model/modelAvailability";
import {
  EMPTY_OPERATOR_POLICY,
  operatorProjectClient,
  operatorProjectClientSync,
  withCanonicalPathsSync,
  type OperatorPolicy,
} from "./operatorPolicy";

const real = (path: string) => (path.startsWith("/tmp") ? `/private${path}` : path);
const canonical = async (path: string) => real(path);
const byKey: OperatorPolicy = {
  ...EMPTY_OPERATOR_POLICY,
  projects: { "/private/tmp/x-client": { client: true } },
};
const byFolder: OperatorPolicy = { ...EMPTY_OPERATOR_POLICY, clientFolders: ["/private/tmp"] };

describe("operatorProjectClient", () => {
  it("applies either side's client restriction to a linked workspace", async () => {
    expect(await operatorProjectClient(byFolder, "/personal", canonical, "/tmp/tree")).toBe(true);
    expect(await operatorProjectClient(byFolder, "/tmp/root", canonical, "/other")).toBe(true);
    expect(await operatorProjectClient(byFolder, "/personal", canonical, "/other")).toBe(false);
  });

  it("expands host Operator rules through aliases without overriding a real-path rule", () => {
    const policy = { ...EMPTY_OPERATOR_POLICY, projects: {
      "/tmp/off": { operator: false },
      "/tmp/override": { operator: true },
      "/private/tmp/override": { operator: false },
    } };
    const expanded = withCanonicalPathsSync(policy, real);
    expect(expanded.projects["/private/tmp/off"].operator).toBe(false);
    expect(expanded.projects["/private/tmp/override"].operator).toBe(false);
    expect(policy.projects).not.toHaveProperty("/private/tmp/off");
  });

  it.each([byKey, byFolder])("sees a client project through another path spelling", async (policy) => {
    expect(await operatorProjectClient(policy, "/tmp/x-client", canonical)).toBe(true);
    expect(operatorProjectClientSync(policy, "/tmp/x-client", real)).toBe(true);
    expect(await operatorProjectClient(policy, "/tmp/x-client", async (path) => path)).toBe(false);
  });

  it("resolves a policy key written with the other spelling", async () => {
    const policy = { ...EMPTY_OPERATOR_POLICY, projects: { "/tmp/y": { client: true } } };
    expect(await operatorProjectClient(policy, "/private/tmp/y", async (p) => p.replace("/private", ""))).toBe(true);
    expect(operatorProjectClientSync(policy, "/private/tmp/y", (p) => p.replace("/private", ""))).toBe(true);
  });

  it("falls back to the lexical answer when canonical throws", async () => {
    const boom = async () => {
      throw new Error("nope");
    };
    const sync = () => {
      throw new Error("nope");
    };
    expect(await operatorProjectClient(byKey, "/tmp/x-client", boom)).toBe(false);
    expect(await operatorProjectClient(byKey, "/private/tmp/x-client", boom)).toBe(true);
    expect(operatorProjectClientSync(byKey, "/tmp/x-client", sync)).toBe(false);
    expect(operatorProjectClientSync(byKey, "/private/tmp/x-client", sync)).toBe(true);
  });

  it("feeds client into the window availability and the run roles", async () => {
    for (const policy of [byKey, byFolder]) {
      const client = await operatorProjectClient(policy, "/tmp/x-client", canonical);
      expect(windowModelAvailability("/tmp/x-client", client).client).toBe(true);
      expect(buildRunModelRoles(policy, "/tmp/x-client", client, []).availability.client).toBe(true);
    }
  });
});
