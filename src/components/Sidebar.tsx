"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { MailNav } from "./LabelTree";
import { ResizeHandle, useStoredWidth, widthVar } from "./Resizable";
import { Logo } from "./Logo";
import { useLeftOpen } from "@/lib/panels";
import { FILE_AREA, useFileDragging, useFileOver, useFileReady } from "@/lib/fileDrop";

type Props = {
  user: { name: string; email: string; isDemo: boolean; triageFrom: string | null };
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
        className={`felt flex shrink-0 flex-col text-side-text transition-transform duration-300 max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-50 max-md:w-[82vw] max-md:max-w-xs max-md:shadow-2xl md:relative md:w-[var(--w)] ${open ? "" : "md:hidden"} ${
          mobileOpen ? "max-md:translate-x-0" : "max-md:-translate-x-full"
        }`}
        style={widthVar(w.width)}
      >
        <ResizeHandle width={w.width} onResize={w.setWidth} onDone={w.save} onReset={w.reset} label="Resize sidebar" />
        <div className="flex items-center gap-2 px-4 py-4">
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
        <FileArea />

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

// Mail to triage, or a card on the board, is filed by dropping it here (it asks which label, if it has
// none), or straight onto a label above. Shown with the lanes.
function FileArea() {
  const ready = useFileReady();
  const dragging = useFileDragging();
  const over = useFileOver(FILE_AREA);
  if (!ready) return null;
  return (
    <div
      data-file-drop={FILE_AREA}
      className={`mx-3 mb-3 shrink-0 rounded-2xl border-2 border-dashed px-3 text-center text-sm transition-all max-md:hidden ${dragging ? "py-5" : "py-2.5"} ${
        over
          ? "scale-[1.02] border-solid border-side-accent bg-side-accent/25 text-side-strong"
          : dragging
            ? "border-side-accent bg-side-strong/10 text-side-strong"
            : "border-side-strong/30 bg-side-strong/5 text-side-muted"
      }`}
    >
      <div className="font-bold">File</div>
      <div className="text-xs">{over ? "Let go to file it" : "Drop a card or mail here, or on a label"}</div>
    </div>
  );
}
