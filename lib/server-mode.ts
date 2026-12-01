// "Server mode": the app running on a web server (accounts.algarvebuilders.net) instead of on one PC.
// Switched on with the environment variable ACCOUNTS_SERVER=1. The desktop app never sets it, so nothing here
// changes how the desktop app behaves.
//
// In server mode:
//  * session cookies are marked Secure (sent only over HTTPS),
//  * the sample-data and "start fresh" tools are switched off (they delete data),
//  * the first administrator can only be created with the setup code ACCOUNTS_SETUP_CODE (normally the
//    administrator file is copied over from the desktop app, so this is never needed),
//  * wrong administrator or company sign-ins are limited per address (lib/login-throttle.ts).
// Edge-runtime safe: plain process.env reads only.

export const serverMode = (): boolean => process.env.ACCOUNTS_SERVER === "1";

/** Secure cookies: on in server mode. COOKIE_SECURE=0 / 1 overrides it (for testing the server over plain http). */
export const secureCookies = (): boolean => (process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === "1" : serverMode());

export function cookieDefaults(maxAgeSeconds: number) {
  return { httpOnly: true, sameSite: "lax" as const, path: "/", secure: secureCookies(), maxAge: maxAgeSeconds };
}
