// A page for monitoring and the container health check: "ok" when the server is up. It shows nothing about the data
// and needs no sign-in (the middleware lets it through).
export const dynamic = "force-dynamic";

export function GET() {
  return new Response("ok", { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
}
