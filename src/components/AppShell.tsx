"use client";

import { Suspense, useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import type { ThemeId } from "@/lib/themes";
import { MailProvider } from "./MailContext";
import { SearchBar } from "./SearchBar";
import { RefreshButton } from "./RefreshButton";
import { Sidebar } from "./Sidebar";
import { ThemeProvider } from "./ThemeContext";
import { Logo } from "./Logo";
import { BoardToggles, LeftToggle } from "./PanelToggle";

type User = { name: string; email: string; isDemo: boolean; triageFrom: string | null };

// The signed-in frame: sidebar plus page. Phones get a top bar with a menu button.
export function AppShell({ user, theme, children }: { user: User; theme: ThemeId; children: React.ReactNode }) {
  return (
    <ThemeProvider initial={theme}>
      <MailProvider me={user.email}>
        <Frame user={user}>{children}</Frame>
      </MailProvider>
    </ThemeProvider>
  );
}

function Frame({ user, children }: { user: User; children: React.ReactNode }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const pathname = usePathname();

  // Navigating (e.g. picking a label) closes the phone menu.
  useEffect(() => setMenuOpen(false), [pathname]);

  return (
    <div className="flex h-full flex-col md:flex-row">
      <header className="felt flex shrink-0 items-center gap-2 px-3 py-2 text-side-strong md:hidden">
        <button onClick={() => setMenuOpen(true)} className="btn btn-icon btn-side px-2 py-1 text-xl" aria-label="Open menu">
          ☰
        </button>
        <Logo size={24} className="shrink-0" />
        <Suspense>
          <SearchBar className="min-w-0 flex-1" />
        </Suspense>
        <RefreshButton className="px-2.5" />
      </header>
      <Sidebar user={user} mobileOpen={menuOpen} onClose={() => setMenuOpen(false)} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-3 border-b border-line bg-cream px-4 py-2 max-md:hidden">
          <LeftToggle />
          <div className="mx-auto flex min-w-0 max-w-2xl flex-1 items-center gap-2">
            <Suspense>
              <SearchBar className="min-w-0 flex-1" />
            </Suspense>
            <RefreshButton />
          </div>
          {/* Room for both kept off the board too, so the search box doesn't move. */}
          <div className="flex min-w-14 items-center justify-end gap-1.5">{pathname.startsWith("/l/") && <BoardToggles />}</div>
        </div>
        <main className="min-h-0 min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}
