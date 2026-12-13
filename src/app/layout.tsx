import type { Metadata, Viewport } from "next";
import { copy } from "@/copy/ja";
import "./globals.css";

export const metadata: Metadata = {
  title: copy.appName,
  description: copy.appDescription,
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f7f4" },
    { media: "(prefers-color-scheme: dark)", color: "#141917" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  );
}
