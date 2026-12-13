import type { MetadataRoute } from "next";
import { copy } from "@/copy/ja";

// Same values as --bg in globals.css (light).
const BACKGROUND = "#f6f7f4";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: copy.appName,
    short_name: copy.appName,
    description: copy.appDescription,
    start_url: "/",
    scope: "/",
    display: "standalone",
    theme_color: BACKGROUND,
    background_color: BACKGROUND,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
