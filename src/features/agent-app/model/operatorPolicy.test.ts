import { describe, expect, it } from "vitest";
import {
  EMPTY_OPERATOR_POLICY,
  operatorProject,
  operatorReach,
  operatorVerifyCommand,
  parseOperatorPolicy,
  reachableProjects,
  withCanonicalPaths,
  withProjectRule,
  type OperatorPolicy,
} from "./operatorPolicy";

const policy: OperatorPolicy = {
  version: 1,
  clientFolders: ["/a/client"],
  projects: {
    "/a/personal-client": { client: true },
    "/a/client/exception": { client: false },
    "/a/off": { operator: false },
  },
};

describe("operator policy", () => {
  it.each([
    ["/a/client", true],
    ["/a/client/nested/project", true],
    ["/a/clientele", false],
    ["/a/personal-client", true],
    ["/a/client/exception", false],
  ])("classifies %s as client=%s", (path, client) => {
    expect(operatorProject(policy, path)).toMatchObject({ path, client });
  });

  it("defaults Operator on and carries the project's verification command", () => {
    const next = withProjectRule(policy, "/a/personal", {
      verifyCommand: "npm test",
    });
    expect(operatorProject(next, "/a/personal/")).toEqual({
      path: "/a/personal/",
      name: "personal",
      client: false,
      operator: true,
      verifyCommand: "npm test",
    });
    expect(operatorProject(policy, "/a/off").operator).toBe(false);
  });

  it.each([
    ["/a/off", "/a/client", "source-off", "Operator is off in off."],
    [
      "/a/client",
      "/a/off",
      "source-client",
      "client is a client project, so this session can only reach sessions in client.",
    ],
    ["/a/personal", "/a/off", "target-off", "Operator is off in off."],
    [
      "/a/personal",
      "/a/client",
      "target-client",
      "That session is in a client project (client), which other projects cannot reach.",
    ],
  ])("checks reach from %s to %s", (source, target, code, message) => {
    expect(operatorReach(policy, source, target)).toEqual({ code, message });
  });

  it("checks off before client on each side", () => {
    const both = withProjectRule(policy, "/a/client", { operator: false });
    expect(operatorReach(both, "/a/client", "/a/off")?.code).toBe("source-off");
    expect(operatorReach(both, "/a/personal", "/a/client")?.code).toBe(
      "target-off",
    );
  });

  it.each(["/a/client", "/a/off"])(
    "always reaches the same project %s",
    (path) => {
      expect(operatorReach(policy, path, `${path}/`)).toBeNull();
    },
  );

  it("compares Windows project and client-folder paths by their keys", () => {
    const windows = { ...policy, clientFolders: ["C:\\Client"] };
    expect(operatorProject(windows, "c:/client/nested").client).toBe(true);
    expect(
      operatorReach(windows, "C:\\Client\\App", "c:/client/app/"),
    ).toBeNull();
  });

  it("matches client folders and rules whatever the letter case", () => {
    expect(operatorProject(policy, "/A/Client/App").client).toBe(true);
    expect(operatorProject(policy, "/a/PERSONAL-client").client).toBe(true);
    expect(operatorProject(policy, "/a/Off").operator).toBe(false);
    expect(operatorReach(policy, "/a/one", "/A/CLIENT/app")?.code).toBe(
      "target-client",
    );
    // An exact key still wins over a case variant.
    const both = withProjectRule(policy, "/a/Off", { operator: true });
    expect(operatorProject(both, "/a/Off").operator).toBe(true);
    expect(operatorProject(both, "/a/off").operator).toBe(false);
  });

  it("allows personal projects to reach each other", () => {
    expect(operatorReach(policy, "/a/one", "/a/two")).toBeNull();
  });

  it("lists own first, deduplicates paths and retains reachable known order", () => {
    const projects = reachableProjects(policy, "/a/own", [
      "/a/two",
      "/a/client",
      "/a/own/",
      "/a/off",
      "/a/two/",
      "/a/one",
    ]);
    expect(projects.map(({ path }) => path)).toEqual([
      "/a/own",
      "/a/two",
      "/a/one",
    ]);
    expect(reachableProjects(policy, "/a/off", ["/a/one"])).toEqual([
      operatorProject(policy, "/a/off"),
    ]);
  });

  it.each([null, undefined, {}, { version: 1 }])(
    "defaults missing policy fields: %j",
    (raw) => {
      expect(parseOperatorPolicy(raw)).toEqual(EMPTY_OPERATOR_POLICY);
    },
  );

  it("drops extra fields, normalizes project keys and trims verification commands", () => {
    expect(
      parseOperatorPolicy({
        version: 1,
        clientFolders: ["/a/client"],
        ignored: true,
        projects: {
          "/a/project/": {
            client: false,
            operator: true,
            verifyCommand: "  npm test  ",
            ignored: 4,
          },
          "/a/empty": { verifyCommand: " " },
        },
      }),
    ).toEqual({
      version: 1,
      clientFolders: ["/a/client"],
      projects: {
        "/a/project": {
          client: false,
          operator: true,
          verifyCommand: "npm test",
        },
        "/a/empty": {},
      },
    });
  });

  it.each([
    false,
    1,
    "{}",
    [],
    { version: 2 },
    { version: null },
    { clientFolders: null },
    { clientFolders: [1] },
    { projects: [] },
    { projects: null },
    { projects: { a: null } },
    { projects: { a: [] } },
    { projects: { a: { client: "yes" } } },
    { projects: { a: { operator: 0 } } },
    { projects: { a: { verifyCommand: false } } },
    { projects: { a: { verifyCommand: "x".repeat(2001) } } },
  ])("refuses malformed policy: %j", (raw) => {
    expect(() => parseOperatorPolicy(raw)).toThrow(
      /^Operator policy is malformed: .+/,
    );
  });

  it("accepts a verification command at the length limit after trimming", () => {
    expect(
      parseOperatorPolicy({
        projects: { a: { verifyCommand: ` ${"x".repeat(2000)} ` } },
      }).projects.a.verifyCommand,
    ).toHaveLength(2000);
  });

  it("changes rules immutably, clears fields and removes the last field's rule", () => {
    const next = withProjectRule(policy, "/a/off/", { client: true });
    expect(next.projects["/a/off"]).toEqual({ operator: false, client: true });
    expect(policy.projects["/a/off"]).toEqual({ operator: false });
    expect(next).not.toBe(policy);
    expect(next.projects).not.toBe(policy.projects);
    const cleared = withProjectRule(next, "/a/off", { operator: undefined });
    expect(cleared.projects["/a/off"]).toEqual({ client: true });
    expect(
      withProjectRule(cleared, "/a/off", { client: undefined }).projects,
    ).not.toHaveProperty("/a/off");
    expect(withProjectRule(policy, "/a/missing", {})).toEqual(policy);
  });
});

describe("withCanonicalPaths", () => {
  const real = async (path: string) => path.replace(/^\/tmp(?=\/|$)/, "/private/tmp");

  it("adds each folder and rule at its real location", async () => {
    const expanded = await withCanonicalPaths(
      {
        version: 1,
        clientFolders: ["/tmp/clients"],
        projects: { "/tmp/off": { operator: false } },
      },
      real,
    );
    expect(operatorProject(expanded, "/private/tmp/clients/x").client).toBe(true);
    expect(operatorProject(expanded, "/private/tmp/off").operator).toBe(false);
    expect(operatorProject(expanded, "/tmp/off").operator).toBe(false);
  });

  it("keeps an explicit rule over a resolved twin", async () => {
    const expanded = await withCanonicalPaths(
      {
        version: 1,
        clientFolders: [],
        projects: {
          "/tmp/app": { client: true },
          "/private/tmp/app": { client: false },
        },
      },
      real,
    );
    expect(operatorProject(expanded, "/private/tmp/app").client).toBe(false);
    expect(operatorProject(expanded, "/tmp/app").client).toBe(true);
  });

  it("keeps the original path when resolving fails, and expands once", async () => {
    let calls = 0;
    const failing = async (path: string) => {
      calls += 1;
      if (path === "/gone") throw new Error("missing");
      return real(path);
    };
    const expanded = await withCanonicalPaths(
      { version: 1, clientFolders: ["/gone", "/tmp/c"], projects: {} },
      failing,
    );
    expect(expanded.clientFolders).toEqual(["/gone", "/tmp/c", "/private/tmp/c"]);
    const before = calls;
    expect(await withCanonicalPaths(expanded, failing)).toBe(expanded);
    expect(calls).toBe(before);
  });
});

describe("operatorVerifyCommand", () => {
  const real = (path: string) => path.replace(/^\/alias(?=\/|$)/, "/real");

  it("follows Rust: the rule at the path wins, even without a command", async () => {
    const rules: OperatorPolicy = {
      version: 1,
      clientFolders: [],
      projects: { "/alias": { client: true }, "/real": { verifyCommand: "npm test" } },
    };
    expect(await operatorVerifyCommand(rules, "/alias", real)).toBeUndefined();
    expect(await operatorVerifyCommand(rules, "/real", real)).toBe("npm test");
  });

  it("matches case, then the real location, and survives a failed lookup", async () => {
    const rules: OperatorPolicy = {
      version: 1,
      clientFolders: [],
      projects: { "/Work/App": { verifyCommand: "make" }, "/real": { verifyCommand: "npm test" } },
    };
    expect(await operatorVerifyCommand(rules, "/work/app", real)).toBe("make");
    expect(await operatorVerifyCommand(rules, "/alias", real)).toBe("npm test");
    const broken = async () => {
      throw new Error("missing");
    };
    expect(await operatorVerifyCommand(rules, "/gone", broken)).toBeUndefined();
  });

  it("tries keys in Rust's sorted order and drops Windows device prefixes", async () => {
    const folded: OperatorPolicy = {
      version: 1,
      clientFolders: [],
      projects: { "/repo": {}, "/Repo": { verifyCommand: "npm test" } },
    };
    // Rust's map is sorted, so "/Repo" comes before "/repo".
    expect(await operatorVerifyCommand(folded, "/REPO", (path) => path)).toBe("npm test");
    const device: OperatorPolicy = {
      version: 1,
      clientFolders: [],
      projects: { "C:/alias": { verifyCommand: "make" }, "\\\\?\\C:\\repo": {} },
    };
    const alias = (path: string) => path.replace(/^C:\/alias/i, "C:/repo");
    expect(await operatorVerifyCommand(device, "C:/repo", alias)).toBeUndefined();
    const unc: OperatorPolicy = {
      version: 1,
      clientFolders: [],
      projects: { "//Server/Share/Repo": { verifyCommand: "npm test" } },
    };
    expect(await operatorVerifyCommand(unc, "\\\\?\\UNC\\Server\\Share\\Repo\\", () => "/none")).toBe("npm test");
  });
});
