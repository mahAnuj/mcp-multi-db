// Installs the packed package the way a user's MCP client does (npx, empty
// cache) and reads one row from a SQLite file through the server. The unit
// tests can't see this: they run on a node_modules where install scripts ran,
// and npm 12 doesn't run them.
//
//   npm run build && node scripts/check-install.mjs [npm version, default latest]
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import Database from "better-sqlite3";

const npmVersion = process.argv[2] ?? "latest";
const dir = mkdtempSync(join(tmpdir(), "mcp-multi-db-install-"));
const env = { ...process.env, npm_config_cache: join(dir, "cache"), npm_config_update_notifier: "false" };
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

let server;
try {
  const [{ filename }] = JSON.parse(run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", dir], process.cwd()));
  writeFileSync(join(dir, "package.json"), "{}");
  run("npm", ["install", "--no-audit", "--no-fund", `npm@${npmVersion}`], dir);
  const npx = join(dir, "node_modules", ".bin", "npx");
  console.log(`npm ${run(join(dir, "node_modules", ".bin", "npm"), ["--version"], dir).trim()}, node ${process.version}`);

  const db = new Database(join(dir, "shop.db"));
  db.exec("CREATE TABLE users (name TEXT); INSERT INTO users VALUES ('Ada')");
  db.close();
  writeFileSync(join(dir, "databases.json"), JSON.stringify([{ id: "shop", type: "sqlite", path: join(dir, "shop.db") }]));

  server = spawn(npx, ["-y", "--package", join(dir, filename), "mcp-multi-db"], {
    cwd: tmpdir(),
    env: { ...env, MCP_DB_CONFIG: join(dir, "databases.json") },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const send = (message) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "1" } } });
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/call", params: { name: "run_query", arguments: { database_id: "shop", sql: "SELECT name FROM users" } } });

  const answer = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no answer in 120 seconds")), 120_000);
    server.on("exit", (code) => reject(new Error(`server stopped with code ${code}`)));
    createInterface({ input: server.stdout }).on("line", (line) => {
      const message = JSON.parse(line);
      if (message.id !== 2) return;
      clearTimeout(timer);
      resolve(message.result?.content?.[0]?.text ?? JSON.stringify(message));
    });
  });
  if (!/"name": "Ada"/.test(answer)) throw new Error(`SQLite query failed: ${answer.slice(0, 300)}`);
  console.log("ok: a fresh install reads SQLite");
} finally {
  server?.removeAllListeners("exit");
  server?.kill();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
