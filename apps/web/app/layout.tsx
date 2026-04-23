import "./globals.css";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { RuntimeProvider } from "../lib/runtime-provider";

export const metadata: Metadata = {
  title: {
    default: "Vibonitor",
    template: "%s · Vibonitor"
  },
  description:
    "Personal OS + vibecoding workspace — sidebar, kanban, embedded terminals, and auto-aggregating daily notes, on web and desktop.",
  applicationName: "Vibonitor",
  authors: [{ name: "Vibonitor" }]
};

export const viewport: Viewport = {
  themeColor: "#09090b",
  width: "device-width",
  initialScale: 1
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-transparent text-zinc-100 antialiased">
        {/*
          RuntimeProvider registers the web/desktop adapter with the runtime DI
          container. It renders nothing, but importing it from the root layout
          guarantees the client bundle initializes the runtime once per boot.
        */}
        <RuntimeProvider />
        {children}
      </body>
    </html>
  );
}
