"use client";

import { useEffect, useState } from "react";
import type { ThemeId } from "@/lib/themes";
import { useTheme } from "./ThemeContext";

// Does the Animation setting (Settings > Appearance) allow movement?
const canMove = () => {
  const m = document.documentElement.dataset.motion;
  return m !== "off" && !(m === "system" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
};

// ---------- a burst where a card lands in Done ----------

type BurstStyle = {
  glyphs?: string[]; // what flies out; plain dots without
  shape?: "dot" | "bubble" | "square" | "dash";
  count: number;
  fall: number; // how far the pieces drop (or rise, if negative) as they fade
  stamp?: boolean; // a wax seal in the middle
  steps?: boolean; // jerky, like a game
};
const BURSTS: Record<ThemeId, BurstStyle> = {
  woodland: { glyphs: ["🍃", "🍂", "🌿"], count: 14, fall: 70 },
  beach: { shape: "bubble", count: 18, fall: -70 },
  georgian: { shape: "dot", count: 14, fall: 50, stamp: true },
  pixel: { shape: "square", count: 16, fall: 40, steps: true },
  studio: { glyphs: ["✦", "✧"], count: 12, fall: 10 },
  dev: { shape: "dash", count: 8, fall: 0 },
  dark: { shape: "dot", count: 12, fall: 20 },
  light: { shape: "dot", count: 12, fall: 20 },
};

type Piece = { dx: number; dy: number; turn: number; size: number; delay: number; color: string; glyph?: string };
type Burst = { id: number; x: number; y: number; style: BurstStyle; pieces: Piece[] };
const EVENT = "mte:burst";
const BURST_MS = 1300;
let nextId = 1;

// Once the card is on show in its new place, burst over it.
export function burstAtCard(threadId: string) {
  if (!canMove()) return;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-card="${CSS.escape(threadId)}"]`);
      const r = el?.getBoundingClientRect();
      if (!r || r.bottom < 0 || r.top > window.innerHeight) return;
      window.dispatchEvent(new CustomEvent(EVENT, { detail: { x: r.left + r.width / 2, y: r.top + r.height / 2 } }));
    }),
  );
}

function makePieces(s: BurstStyle): Piece[] {
  return Array.from({ length: s.count }, (_, i) => {
    const angle = (i / s.count) * Math.PI * 2 + Math.random() * 0.5;
    const reach = 70 + Math.random() * 70;
    return {
      dx: Math.cos(angle) * reach * 1.3,
      dy: Math.sin(angle) * reach * 0.8,
      turn: s.shape === "dash" ? (angle * 180) / Math.PI : Math.random() * 540 - 270,
      size: 7 + Math.random() * 8,
      delay: Math.random() * 80,
      color: `var(--lane-${(i % 6) + 1}-bar)`,
      glyph: s.glyphs?.[i % s.glyphs.length],
    };
  });
}

export function Bursts() {
  const { theme } = useTheme();
  const [bursts, setBursts] = useState<Burst[]>([]);
  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const onBurst = (e: Event) => {
      const { x, y } = (e as CustomEvent<{ x: number; y: number }>).detail;
      const id = nextId++;
      const style = BURSTS[theme.id];
      setBursts((prev) => [...prev, { id, x, y, style, pieces: makePieces(style) }]);
      const t = setTimeout(() => {
        timers.delete(t);
        setBursts((prev) => prev.filter((b) => b.id !== id));
      }, BURST_MS);
      timers.add(t);
    };
    window.addEventListener(EVENT, onBurst);
    return () => {
      window.removeEventListener(EVENT, onBurst);
      timers.forEach(clearTimeout);
    };
  }, [theme.id]);

  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-40 overflow-hidden">
      {bursts.map((b) => (
        <div key={b.id} className="absolute" style={{ left: b.x, top: b.y }}>
          <span className="burst-ring" />
          {b.style.stamp && <span className="burst-stamp">✓</span>}
          {b.pieces.map((p, i) => (
            <span
              key={i}
              className={`burst-piece ${b.style.steps ? "burst-steps" : ""} ${p.glyph ? "" : `burst-${b.style.shape}`}`}
              style={
                {
                  "--dx": `${p.dx}px`,
                  "--dy": `${p.dy}px`,
                  "--fall": `${b.style.fall}px`,
                  "--turn": `${p.turn}deg`,
                  "--from": b.style.shape === "dash" ? `${p.turn}deg` : "0deg",
                  animationDelay: `${p.delay}ms`,
                  color: p.color,
                  ...(p.glyph ? { fontSize: p.size + 6 } : { width: b.style.shape === "dash" ? p.size * 2 : p.size, height: b.style.shape === "dash" ? 3 : p.size }),
                } as Record<string, string | number>
              }
            >
              {p.glyph}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

// ---------- a fanfare or a visitor when triage empties ----------

const PARADE: ThemeId[] = ["studio", "light", "dark"];
const PARADE_MS = 4800;

export function Visitor(p: { lift: boolean; onDone: () => void }) {
  const { theme } = useTheme();
  return PARADE.includes(theme.id) ? <Fanfare onDone={p.onDone} /> : <Walker {...p} />;
}

// Ticker tape over the whole screen, and the news in the middle. With animation
// off, just the news.
function Fanfare({ onDone }: { onDone: () => void }) {
  const { theme } = useTheme();
  const [strips] = useState(() =>
    canMove()
      ? Array.from({ length: 110 }, (_, i) => ({
          left: Math.random() * 100,
          length: 10 + Math.random() * 22,
          delay: Math.random() * 1400,
          time: 2200 + Math.random() * 1200,
          drift: Math.random() * 160 - 80,
          turn: (Math.random() < 0.5 ? -1 : 1) * (360 + Math.random() * 900),
          color: `var(--lane-${(i % 6) + 1}-bar)`,
        }))
      : [],
  );
  useEffect(() => {
    const t = setTimeout(onDone, PARADE_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  }, []);
  return (
    <div className="pointer-events-none fixed inset-0 z-50 overflow-hidden">
      {strips.map((t, i) => (
        <span
          key={i}
          aria-hidden
          className="tickertape"
          style={
            {
              left: `${t.left}%`,
              height: t.length,
              background: t.color,
              animationDelay: `${t.delay}ms`,
              animationDuration: `${t.time}ms`,
              "--drift": `${t.drift}px`,
              "--turn": `${t.turn}deg`,
            } as React.CSSProperties
          }
        />
      ))}
      <div role="status" className="card-tactile animate-pop absolute top-1/3 left-1/2 w-max max-w-[85vw] -translate-x-1/2 rounded-2xl px-6 py-3 text-center font-display text-2xl font-bold text-walnut">
        {theme.text.sorted}
      </div>
    </div>
  );
}

const IN_MS = 2400;
const STAY_MS = 3600;
const OUT_MS = 2600;

// Walks in along the bottom of the board, says its piece and walks off. With
// animation off it just stands there for a moment.
function Walker({ lift, onDone }: { lift: boolean; onDone: () => void }) {
  const { theme } = useTheme();
  const [moves] = useState(canMove);
  const [phase, setPhase] = useState<"in" | "stay" | "out">(moves ? "in" : "stay");
  useEffect(() => {
    const t = setTimeout(
      () => (phase === "in" ? setPhase("stay") : phase === "stay" && moves ? setPhase("out") : onDone()),
      phase === "in" ? IN_MS : phase === "stay" ? STAY_MS : OUT_MS,
    );
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one timer per phase
  }, [phase]);
  return (
    // No height of its own: it stands on the bottom edge of the board.
    <div className="pointer-events-none relative z-20 h-0 shrink-0 [overflow-x:clip]">
      <div className={`absolute inset-x-0 transition-[bottom] duration-300 ${lift ? "bottom-16" : "bottom-0"}`}>
        <div className={`visitor-path visitor-${phase}`} style={{ animationDuration: `${phase === "out" ? OUT_MS : IN_MS}ms` }}>
          <div className="relative w-24">
            <div className={`text-walnut ${phase === "stay" ? "" : "visitor-walking"} ${theme.id === "pixel" ? "visitor-steps" : ""}`}>
              <Character theme={theme.id} />
            </div>
            <div
              role="status"
              className={`card-tactile absolute bottom-full left-1/2 mb-1 w-max max-w-56 -translate-x-1/4 rounded-2xl px-3 py-1.5 text-sm font-semibold text-bark transition-opacity duration-300 ${
                phase === "stay" ? "opacity-100" : "opacity-0"
              }`}
            >
              {theme.text.sorted}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// Drawn in the theme's own colours. Legs are the .leg parts, which swing while walking.
function Character({ theme }: { theme: ThemeId }) {
  const ink = { fill: "none", stroke: "currentColor", strokeWidth: 2.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  const svg = (children: React.ReactNode) => (
    <svg viewBox="0 0 96 64" className="block w-24 overflow-visible" aria-hidden>
      {children}
    </svg>
  );
  switch (theme) {
    case "woodland": // a hedgehog
      return svg(
        <>
          <g {...ink}>
            <path className="leg" d="M34 54v8" />
            <path className="leg leg-b" d="M44 54v8" />
            <path className="leg" d="M58 54v8" />
            <path className="leg leg-b" d="M66 54v8" />
          </g>
          <g className="torso">
            <path
              {...ink}
              fill="var(--color-terracotta)"
              d="M22 54l-4-7 5-3-5-8 8 0-3-9 9 2 1-9 8 5 4-9 6 7 7-6 3 9 8-2 0 9 6 4-2 6z"
            />
            <path {...ink} fill="var(--color-cream)" d="M62 54c-4-9-2-18 5-21 9-3 13 8 22 15 2 2 0 6-4 6z" />
            <circle cx="72" cy="42" r="2" fill="currentColor" />
            <circle cx="88.5" cy="49.5" r="3" fill="currentColor" />
            <path {...ink} d="M76 50c2 1.5 4 1.5 6 0" />
          </g>
        </>,
      );
    case "beach": // a crab
      return svg(
        <>
          <g {...ink}>
            <path className="leg" d="M32 48l-10 14" />
            <path className="leg leg-b" d="M38 51l-5 11" />
            <path className="leg" d="M58 51l5 11" />
            <path className="leg leg-b" d="M64 48l10 14" />
          </g>
          <g className="torso">
            <path {...ink} d="M28 40c-10 0-13-6-13-12M68 40c10 0 13-6 13-12" />
            <path {...ink} fill="var(--color-terracotta)" d="M15 30c-9-4-8-16 1-18l1 8 6-6c5 8 1 16-8 16zM81 30c9-4 8-16-1-18l-1 8-6-6c-5 8-1 16 8 16z" />
            <path {...ink} d="M42 30v-9M54 30v-9" />
            <ellipse {...ink} fill="var(--color-terracotta)" cx="48" cy="42" rx="23" ry="14" />
            <circle {...ink} fill="var(--color-cream)" cx="42" cy="18" r="4.5" />
            <circle {...ink} fill="var(--color-cream)" cx="54" cy="18" r="4.5" />
            <circle cx="43" cy="18" r="1.8" fill="currentColor" />
            <circle cx="55" cy="18" r="1.8" fill="currentColor" />
            <path {...ink} d="M41 45c4 4 10 4 14 0" />
          </g>
        </>,
      );
    case "georgian": // a goose with the post
      return svg(
        <>
          <g {...ink} stroke="var(--color-terracotta)">
            <path className="leg" d="M40 50v11h6" />
            <path className="leg leg-b" d="M48 50v11h6" />
          </g>
          <g className="torso">
            <path {...ink} fill="var(--color-cream)" d="M16 34c-4-3-7-3-9-2 1 12 15 20 34 20 17 0 24-9 24-20l0-14c0-9-13-9-13-1 0 8-2 13-8 15-9 3-19 4-28 2z" />
            <path {...ink} d="M24 38c6 6 18 7 25 1" />
            <path {...ink} fill="var(--color-terracotta)" d="M65 15l13 4-13 4z" />
            <circle cx="60" cy="16" r="1.8" fill="currentColor" />
            <path {...ink} fill="var(--color-cream)" d="M73 21h20v13H73z" />
            <path {...ink} strokeWidth={1.8} d="M73 21l10 7 10-7" />
            <circle cx="83" cy="29" r="2.8" fill="var(--color-terracotta)" />
          </g>
        </>,
      );
    case "pixel": // an office robot
      return svg(
        <g shapeRendering="crispEdges" fill="currentColor">
          <g className="leg">
            <path d="M34 48h8v12h-8zM34 60h12v4H34z" />
          </g>
          <g className="leg leg-b">
            <path d="M54 48h8v12h-8zM54 60h12v4H54z" />
          </g>
          <g className="torso">
            <path d="M46 0h4v8h-4zM28 8h40v42H28zM20 28h8v12h-8zM68 28h8v12h-8z" />
            <path fill="var(--color-cream)" d="M32 12h32v18H32z" />
            <path fill="var(--color-terracotta)" d="M44 0h8v4h-8zM32 34h32v12H32z" />
            <path d="M38 16h6v8h-6zM54 16h6v8h-6zM44 26h10v2H44z" />
            <path fill="var(--color-cream)" d="M36 38h4v4h-4zM44 38h4v4h-4z" />
          </g>
        </g>,
      );
    case "dev": // a cursor
      return (
        <div className="torso mb-2 w-max font-mono text-sm font-bold text-ink">
          $ triage<span className="visitor-caret ml-1 inline-block h-4 w-2 bg-terracotta align-middle" />
        </div>
      );
    default: // the plain themes have a ticker-tape parade instead (see Fanfare)
      return null;
  }
}
