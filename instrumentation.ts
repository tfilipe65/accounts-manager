// Runs once when the server starts. It makes "stop" a CLEAN shutdown: every open company database is closed properly
// before the process exits, so a restart, an update, quitting the app or a reboot never leaves a database half-written.
//
// Two triggers, each switched on by the environment of whoever starts the server:
//  * NEXT_MANUAL_SIG_HANDLE=true (the web server): the stop signals (SIGTERM from Docker/systemd, SIGINT). Next.js then
//    leaves them to this handler.
//  * ACCOUNTS_SHUTDOWN_ON_STDIN_CLOSE=1 (the desktop app): the app keeps a pipe open to the server's input and quits by
//    closing it. A closed pipe also happens if the app itself is force-stopped, so that is covered too.
//
// It deliberately imports nothing from the app: it reads the registry of open databases that lib/db.ts keeps on the
// process (global.__pgliteByCompany__). An import here would make Next's file tracer pull the whole project folder
// into the server bundle.
type Closable = { close(): Promise<void> };

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const bySignal = !!process.env.NEXT_MANUAL_SIG_HANDLE;
  const byPipe = process.env.ACCOUNTS_SHUTDOWN_ON_STDIN_CLOSE === "1";
  if (!bySignal && !byPipe) return;

  let stopping = false;
  const stop = async (why: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[accounts] ${why}: closing the company databases...`);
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

  if (bySignal) {
    process.on("SIGTERM", () => void stop("SIGTERM"));
    process.on("SIGINT", () => void stop("SIGINT"));
  }
  if (byPipe) {
    // The desktop app never writes anything: the pipe ending is the message.
    process.stdin.on("end", () => void stop("the app closed the pipe"));
    process.stdin.on("close", () => void stop("the app closed the pipe"));
    process.stdin.on("error", () => void stop("the pipe to the app broke"));
    process.stdin.resume();
  }
}
