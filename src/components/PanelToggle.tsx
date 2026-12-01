"use client";

import { useBottomOpen, useLeftOpen, useRightOpen, useTriageCount } from "@/lib/panels";

type Side = "left" | "bottom" | "right";
const BARS: Record<Side, React.SVGProps<SVGRectElement>> = {
  left: { x: 3, y: 4, width: 6, height: 16 },
  bottom: { x: 3, y: 14, width: 18, height: 6 },
  right: { x: 15, y: 4, width: 6, height: 16 },
};

// The usual panel icon: a window with one side marked, filled in while it's open.
function PanelIcon({ side, open }: { side: Side; open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-[1.125rem] w-[1.125rem]" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinejoin="round" aria-hidden>
      <rect {...BARS[side]} fill={open ? "currentColor" : "none"} fillOpacity={0.85} />
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
    </svg>
  );
}

function Toggle({ side, open, onToggle, name, disabled, badge }: { side: Side; open: boolean; onToggle: () => void; name: string; disabled?: string; badge?: number }) {
  const label = disabled ?? `${open ? "Hide" : "Show"} ${name}`;
  return (
    <button onClick={onToggle} disabled={!!disabled} aria-expanded={open} aria-label={label} title={label} className="btn btn-icon relative px-1 py-0.5">
      <PanelIcon side={side} open={open && !disabled} />
      {!!badge && (
        <span className="absolute -top-1.5 -right-1.5 rounded-full bg-terracotta px-1 text-[0.625rem] leading-4 font-bold text-cream">{badge > 99 ? "99+" : badge}</span>
      )}
    </button>
  );
}

// Points right when shut and down when open; with `down`, down when shut and up when open.
export function Chevron({ open, down = false }: { open: boolean; down?: boolean }) {
  const turn = down ? (open ? "rotate-180" : "") : open ? "" : "-rotate-90";
  return (
    <svg viewBox="0 0 16 16" className={`h-3 w-3 transition-transform ${turn}`} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m3 5.5 5 5 5-5" />
    </svg>
  );
}

// A section's header inside a panel: a chevron and its name; the whole row folds it.
export function FoldHeader({
  title,
  open,
  onToggle,
  hint,
  className = "",
  children,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  hint?: string;
  className?: string;
  children?: React.ReactNode; // counts and the like, beside the name
}) {
  return (
    <div className={`flex cursor-pointer items-center gap-2 ${className}`} onClick={onToggle} title={hint}>
      <button aria-expanded={open} aria-label={`${open ? "Fold" : "Show"} ${title}`} className="btn btn-icon">
        <Chevron open={open} />
      </button>
      <h3 className="text-sm font-semibold text-walnut">{title}</h3>
      {children}
    </div>
  );
}

export function LeftToggle() {
  const [open, toggle] = useLeftOpen();
  return <Toggle side="left" open={open} onToggle={toggle} name="the sidebar" />;
}

// On the board only: they belong to it.
export function BoardToggles() {
  const [bottom, toggleBottom] = useBottomOpen();
  const [right, toggleRight] = useRightOpen();
  const count = useTriageCount();
  return (
    <>
      <Toggle
        side="bottom"
        open={bottom}
        onToggle={toggleBottom}
        name="triage"
        disabled={count === null ? "Nothing to triage here" : undefined}
        badge={!bottom && count ? count : undefined}
      />
      <Toggle side="right" open={right} onToggle={toggleRight} name="tasks and summary" />
    </>
  );
}
