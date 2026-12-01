// Runs once when the server starts. On the live server (NEXT_MANUAL_SIG_HANDLE=true) it makes "stop" a clean shutdown:
// every open company database is closed properly before the process exits, so a restart, an update or a server reboot
// never leaves a database half-written. (Next.js then leaves the stop signals to this handler.)
//
// It deliberately imports nothing from the app: it reads the registry of open databases that lib/db.ts keeps on the
// process (global.__pgliteByCompany__). An import here would make Next's file tracer pull the whole project folder
// into the server bundle.
type Closable = { close(): Promise<void> };

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.NEXT_MANUAL_SIG_HANDLE) return;
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[accounts] ${signal}: closing the company databases...`);
    try {
      const open = (globalThis as { __pgliteByCompany__?: Map<string, Promise<Closable>> }).__pgliteByCompany__;
      const closing = [...(open?.values() ?? [])].map(async (p) => {
        try {
          await (await p).close();
        } catch {
          // already closed or never opened
        }
      });
      await Promise.race([Promise.all(closing), new Promise((r) => setTimeout(r, 25000))]);
    } catch (e) {
      console.error("[accounts] error while closing:", e);
    }
    console.log("[accounts] stopped.");
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
}
