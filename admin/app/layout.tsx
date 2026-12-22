import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ToastProvider } from "@/components/ToastProvider";
import CommandPalette from "@/components/CommandPalette";
import PwaManager from "@/components/PwaManager";
import MobileBottomNav from "@/components/MobileBottomNav";

export const metadata: Metadata = {
  title: "JDA Kimyo Quiz — Admin Panel",
  description: "JDA Kimyo Quiz Telegram boti zamonaviy boshqaruv markazi",
  applicationName: "JDA Admin",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "JDA Admin",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#ffffff",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="uz">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <ToastProvider>
          {children}
          <PwaManager />
          <MobileBottomNav />
          <CommandPalette />
        </ToastProvider>
      </body>
    </html>
  );
}
