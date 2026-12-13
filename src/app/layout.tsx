import type { Metadata, Viewport } from "next";
import { copy } from "@/copy/ja";
import "./globals.css";

export const metadata: Metadata = {
  title: copy.appName,
  description: copy.appDescription,
  appleWebApp: { capable: true, title: copy.appName, statusBarStyle: "default" },
  icons: { apple: "/icons/apple-touch-icon.png" },
  other: { "apple-mobile-web-app-capable": "yes" },
};

export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f7f4" },
    { media: "(prefers-color-scheme: dark)", color: "#141917" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ja">
      <body>
        {children}
        {process.env.NODE_ENV === "production" && (
          <script
            dangerouslySetInnerHTML={{
              __html:
                "if('serviceWorker' in navigator)addEventListener('load',function(){navigator.serviceWorker.register('/sw.js',{scope:'/'}).catch(function(){})})",
            }}
          />
        )}
      </body>
    </html>
  );
}
