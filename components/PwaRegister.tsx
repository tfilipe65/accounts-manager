"use client";

import { useEffect } from "react";

/** Registers the (cache-free) service worker so the web version can be installed as an app. Not used inside the desktop program. */
export default function PwaRegister() {
  useEffect(() => {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") return;
    if (window.location.protocol !== "https:" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // installing as an app is a convenience; the site works without it
    });
  }, []);
  return null;
}
