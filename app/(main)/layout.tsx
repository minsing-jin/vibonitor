import Link from "next/link";
import { CommandPalette } from "@/components/vibo/command-palette";

export default function MainLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-screen w-full max-w-7xl flex-col px-6 py-8 sm:px-8 lg:px-12">
      <header className="mb-8 flex items-center justify-between border-b border-zinc-800 pb-4">
        <div className="flex items-center gap-4">
          <Link href="/" className="text-xl font-semibold tracking-tight text-zinc-100">
            Vibonitor
          </Link>
          <p className="text-sm text-zinc-400">Developer Meta Dashboard</p>
        </div>
        <CommandPalette />
      </header>
      <main className="flex-1">{children}</main>
    </div>
  );
}
