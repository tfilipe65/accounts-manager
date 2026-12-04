import type { MetadataRoute } from "next";

// Makes the web version installable as an app (the install icon in Edge/Chrome's address bar).
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/companies",
    name: "Accounts Manager",
    short_name: "Accounts",
    description: "Bookkeeping for the Algarve Builders companies",
    start_url: "/companies",
    scope: "/",
    display: "standalone",
    background_color: "#f4f4f2",
    theme_color: "#1b4b66",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}
