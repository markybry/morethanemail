"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { MailNav } from "./LabelTree";
import { ResizeHandle, useStoredWidth, widthVar } from "./Resizable";
import { Logo } from "./Logo";
import { useLeftOpen } from "@/lib/panels";

type Props = {
  user: { name: string; email: string; isDemo: boolean };
  mobileOpen: boolean;
  onClose: () => void;
};

// On desktop the sidebar sits beside the board; on phones it slides in over it.
export function Sidebar({ user, mobileOpen, onClose }: Props) {
  const pathname = usePathname();
  const [open] = useLeftOpen(); // on a desktop; on phones the menu button opens it
  const w = useStoredWidth("mte.w.side", 380, 200, 720);

  return (
    <>
      {mobileOpen && <div className="animate-fade-in fixed inset-0 z-40 bg-shadow/40 md:hidden" onClick={onClose} />}
      <nav
        data-sidebar
        className={`felt flex shrink-0 flex-col text-side-text transition-transform duration-300 max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-50 max-md:w-[82vw] max-md:max-w-xs max-md:shadow-2xl md:relative md:z-20 md:shadow-(--elev-dock-right) md:w-[var(--w)] ${open ? "" : "md:hidden"} ${
          mobileOpen ? "max-md:translate-x-0" : "max-md:-translate-x-full"
        }`}
        style={widthVar(w.width)}
      >
        <ResizeHandle width={w.width} onResize={w.setWidth} onDone={w.save} onReset={w.reset} label="Resize sidebar" />
        {/* On a desktop the logo is in the top bar; here it heads the phone menu. */}
        <div className="flex items-center gap-2 px-4 py-4 md:hidden">
          <Logo size={28} className="animate-pop shrink-0 hover:animate-wiggle" />
          <span className="font-display text-lg font-semibold tracking-tight text-side-strong">More Than Email</span>
          <button onClick={onClose} className="btn btn-icon btn-side ml-auto text-xl md:hidden" aria-label="Close menu">
            ×
          </button>
        </div>

        {/* The label tree takes all the room left over, down to the footer. */}
        <div className="mt-2 min-h-0 flex-1 overflow-y-auto pb-4">
          <MailNav />
        </div>

        <div className="space-y-2 border-t border-dashed border-side-strong/20 px-4 py-3 text-xs">
          <Link
            href="/settings"
            className={`-mx-2 flex items-center gap-2 rounded-xl px-2 py-1 text-sm font-semibold transition hover:bg-white/10 ${
              pathname === "/settings" ? "bg-side-strong/15 text-side-strong" : ""
            }`}
          >
            ⚙ Settings
          </Link>
          <div>
            <div className="truncate font-semibold text-side-strong">{user.name}</div>
            <div className="truncate text-side-muted">{user.isDemo ? "Demo mode · sample emails" : user.email}</div>
            <form action="/api/auth/logout" method="post">
              <button className="btn btn-side mt-2">Sign out</button>
            </form>
          </div>
        </div>
      </nav>
    </>
  );
}
