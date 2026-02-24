import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Vibonitor Meta Dashboard",
  description: "Manage multiple GitHub repositories from one developer-focused dashboard"
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko" className="dark">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased">{children}</body>
    </html>
  );
}
