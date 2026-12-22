// node tests/smoke/cloud-fake-hetzner.mjs <requests.json> [port]            serve until killed or 3 minutes pass
// node tests/smoke/cloud-fake-hetzner.mjs <requests.json> <port> --detach    start that in the background, return once it answers
// node tests/smoke/cloud-fake-hetzner.mjs <requests.json> <port> --check     fail unless the app deleted the server, then stop the fake server
// cloud-machines.json uses 43861. Omit the port to let the OS pick one.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { fileURLToPath } from "node:url";

const [, , logPath, port = "0", mode] = process.argv;
if (!logPath) {
  throw new Error("Expected a request log path and an optional port");
}

if (mode === "--check") {
  const seen = JSON.parse(readFileSync(logPath, "utf8"));
  const has = (method, path) => seen.some((r) => r.method === method && r.path === path && r.authorized);
  // The app holds no record of this server, so it does not know the key to delete with it.
  const missing = [["DELETE", "/servers/42"]].filter(([m, p]) => !has(m, p));
  // Stop the server this run started, so the next run does not meet its leftover state.
  try {
    process.kill(Number(readFileSync(`${logPath}.pid`, "utf8")));
  } catch {
    // It has already gone.
  }
  // The app must look at the server before deleting it (is it ours?) and after (is it gone?).
  const at = (method) => seen.findIndex((r) => r.method === method && r.path === "/servers/42");
  const checkedAfter = seen.slice(at("DELETE") + 1).some((r) => r.method === "GET" && r.path === "/servers/42");
  if (!missing.length && !(at("GET") >= 0 && at("GET") < at("DELETE") && checkedAfter)) {
    missing.push(["GET before and after the DELETE", "/servers/42"]);
  }
  const unauthorized = seen.filter((r) => !r.authorized);
  if (missing.length || unauthorized.length) {
    throw new Error(`missing ${JSON.stringify(missing)}, without the token ${JSON.stringify(unauthorized)}`);
  }
  console.log(`${seen.length} requests, all with the token; server deleted`);
  process.exit(0);
}

if (mode === "--detach") {
  const answers = () => new Promise((done) => {
    const socket = connect(Number(port), "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); done(true); });
    socket.once("error", () => done(false));
  });
  if (await answers()) {
    throw new Error(`port ${port} is already taken, maybe by an earlier run's fake Hetzner server`);
  }
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), logPath, port], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  writeFileSync(`${logPath}.pid`, String(child.pid));
  const until = Date.now() + 5000;
  while (!(await answers())) {
    if (Date.now() > until) {
      throw new Error(`the fake Hetzner server did not start on port ${port}`);
    }
    await new Promise((wait) => setTimeout(wait, 50));
  }
  process.exit(0);
}

// A smoke run is over long before this, so a server nobody stopped still goes away.
setTimeout(() => process.exit(0), 180_000);

const location = { id: 1, name: "sin", city: "Singapore" };
function offer(name, cores, hourly, monthly, deprecation = null) {
  return {
    name, cores, architecture: "x86", memory: cores * 2, disk: cores * 40,
    locations: [{ ...location, available: true, deprecation }],
    prices: [{
      location: location.name,
      price_hourly: { gross: hourly },
      price_monthly: { gross: monthly },
    }],
  };
}

const types = [
  offer("cpx32", 4, "0.024", "16.00"),
  offer("cpx22", 2, "0.012", "8.00"),
  offer("cpx11", 2, "0.006", "4.00", { announced: "2026-01-01T00:00:00Z" }),
];
const server = {
  id: 42, name: "monocode-a1b2c3", labels: { monocode: "cloud" },
  server_type: { name: "cpx22" }, location,
  public_net: { ipv4: { ip: "203.0.113.7" } },
};
const key = { id: 73, name: server.name, labels: server.labels };
let serverExists = true;
let keyExists = true;
const requests = [];
const api = createServer((req, res) => {
  const { method, url } = req;
  const authorized = req.headers.authorization === "Bearer SmokeHetznerToken";
  // Keep the pagination and selector for inspection, never the request headers.
  requests.push({ method, path: url, authorized });
  writeFileSync(logPath, JSON.stringify(requests, null, 2));

  function reply(status, body) {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  }
  if (!authorized) {
    return reply(401, { error: { code: "unauthorized", message: "Invalid token" } });
  }
  const { pathname, searchParams } = new URL(url, "http://127.0.0.1");
  if (method === "GET") {
    if (pathname === "/locations") {
      return reply(200, { locations: [location] });
    }
    if (pathname === "/server_types") {
      return reply(200, { server_types: types });
    }
    if (pathname === "/servers" && searchParams.get("label_selector") === "monocode=cloud") {
      return reply(200, { servers: serverExists ? [server] : [] });
    }
    // The app checks ownership before deleting and polls for not_found afterwards.
    if (pathname === "/servers/42" && serverExists) {
      return reply(200, { server });
    }
    if (pathname === "/ssh_keys") {
      return reply(200, { ssh_keys: keyExists ? [key] : [] });
    }
  }
  if (method === "DELETE" && pathname === "/servers/42" && serverExists) {
    serverExists = false;
    return reply(200, { action: { status: "success" } });
  }
  if (method === "DELETE" && pathname === "/ssh_keys/73" && keyExists) {
    keyExists = false;
    return reply(204);
  }
  return reply(404, { error: { code: "not_found", message: "Resource not found" } });
});

api.listen(Number(port), "127.0.0.1", () => {
  writeFileSync(logPath, "[]");
  console.log(api.address().port);
});
