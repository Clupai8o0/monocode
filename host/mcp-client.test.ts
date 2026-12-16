import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it("accepts MCP credentials only through the environment", () => {
  const cwd = mkdtempSync(join(tmpdir(), "monocode-mcp-cli-"));
  try {
    // Node stands in for the MCP executable and runs this local script as its subcommand.
    writeFileSync(join(cwd, "mcp"), `
      if (!process.env.MONOCODE_MCP_TOKEN || process.argv.length !== 2) process.exit(2);
      require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
        const { id } = JSON.parse(line);
        if (id) console.log(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));
      });
    `);
    const args = [resolve("scripts/mcp-client.mjs"), "--bin", process.execPath, "--endpoint-file", "endpoint"];
    const options = { cwd, encoding: "utf8" as const, env: { MONOCODE_MCP_TOKEN: "fixture" }, timeout: 5000 };
    const valid = spawnSync(process.execPath, args, options);
    expect(valid.status).toBe(0);
    const invalid = spawnSync(process.execPath, [...args, "--token", "unused"], options);
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain("MONOCODE_MCP_TOKEN");
    expect(invalid.stderr).not.toContain("unused");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
