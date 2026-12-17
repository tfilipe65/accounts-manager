import fs from "fs";
import path from "path";
import type { NextConfig } from "next";

const { version } = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")) as { version: string };

const nextConfig: NextConfig = {
  // Shown beside the app name so a screen always says which build it is.
  env: { NEXT_PUBLIC_APP_VERSION: version },
  // The desktop installer ships a self-contained server (BUILD_STANDALONE=1, set by
  // scripts/prepare-desktop.mjs); ordinary `next dev` / `next build` leave this off.
  output: process.env.BUILD_STANDALONE === "1" ? "standalone" : undefined,
  experimental: {
    // The proxy (middleware) layer buffers an upload and cuts it off at 10 MB by default, so a company backup (about 20 MB and growing)
    // reached "Restore from a file" damaged: "The file could not be read." The route itself allows 400 MB.
    proxyClientMaxBodySize: "400mb",
    // On the live server the web address the browser uses is allowed to send forms (set when the server image is built).
    ...(process.env.ACCOUNTS_ALLOWED_ORIGINS
      ? { serverActions: { allowedOrigins: process.env.ACCOUNTS_ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean) } }
      : {}),
  },
  // The embedded database loads its WebAssembly files from node_modules at run time.
  serverExternalPackages: ["@electric-sql/pglite"],
  // The server bundle must carry only what the app needs. The file tracer follows the project folder
  // (the app reads its schema and seed from a folder at run time), so without this it would copy the
  // installer's own previous build output, the Rust target folder and the Excel documents into it.
  outputFileTracingExcludes: {
    "/*": ["./desktop-bundle/**", "./src-tauri/**", "./docs/**", "./db/**", "./.claude/**", "./scripts/**"],
  },
  // An unrelated stray package-lock.json in C:\Users\tony\ otherwise makes
  // Turbopack misdetect that as the workspace root instead of this project.
  turbopack: {
    root: path.join(__dirname),
  },
};

export default nextConfig;
