// Builds the web app as a self-contained Next server for the WEB SERVER (accounts.algarvebuilders.net) and gathers
// everything it needs into server-bundle/ (git-ignored):
//   server/                  Next standalone output (server.js, .next, node_modules ...)
//   db/seed.sql, db/charts/  first-run data of a new company
//   db/migrations/           the schema, applied to a company's database when it is opened
//   db/profiles/             empty on purpose: profiles hold real company details and are never shipped
//   tools/verify-data.mjs    prints a fingerprint of every company's data (to prove a migration copied everything)
// Run by deploy/Dockerfile (on Linux, so the build carries no Windows paths). Same build as the desktop installer's,
// minus the Node runtime and the Tauri shell.
import { spawnSync } from "child_process";
import { cpSync, existsSync, mkdirSync, rmSync, copyFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "server-bundle");
const run = (cmd, args, env = {}) => {
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: process.platform === "win32", env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed`);
};

run("node", ["scripts/build-chart.mjs"]);
rmSync(out, { recursive: true, force: true });
run("npx", ["next", "build"], { BUILD_STANDALONE: "1" });

mkdirSync(out, { recursive: true });
cpSync(path.join(root, ".next", "standalone"), path.join(out, "server"), { recursive: true });
cpSync(path.join(root, ".next", "static"), path.join(out, "server", ".next", "static"), { recursive: true });
if (existsSync(path.join(root, "public"))) cpSync(path.join(root, "public"), path.join(out, "server", "public"), { recursive: true });
mkdirSync(path.join(out, "db", "profiles"), { recursive: true });
cpSync(path.join(root, "db", "migrations"), path.join(out, "db", "migrations"), { recursive: true });
copyFileSync(path.join(root, "db", "seed.sql"), path.join(out, "db", "seed.sql"));
cpSync(path.join(root, "db", "charts"), path.join(out, "db", "charts"), { recursive: true });
mkdirSync(path.join(out, "tools"), { recursive: true });
copyFileSync(path.join(root, "scripts", "verify-data.mjs"), path.join(out, "tools", "verify-data.mjs"));
console.log("server-bundle ready:", out);
