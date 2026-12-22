// How a column of the board looks, whatever the columns are (lists, next steps,
// labels, people). Each gets its own colour (defined per theme in globals.css),
// cycling through these. Literal class names so Tailwind keeps them.
export const LANE_THEMES = [
  { box: "bg-[var(--lane-1-bg)] ring-[var(--lane-1-ring)]", bar: "bg-[var(--lane-1-bar)]", text: "text-[var(--lane-1-text)]", count: "bg-[var(--lane-1-bar)]" },
  { box: "bg-[var(--lane-2-bg)] ring-[var(--lane-2-ring)]", bar: "bg-[var(--lane-2-bar)]", text: "text-[var(--lane-2-text)]", count: "bg-[var(--lane-2-bar)]" },
  { box: "bg-[var(--lane-3-bg)] ring-[var(--lane-3-ring)]", bar: "bg-[var(--lane-3-bar)]", text: "text-[var(--lane-3-text)]", count: "bg-[var(--lane-3-bar)]" },
  { box: "bg-[var(--lane-4-bg)] ring-[var(--lane-4-ring)]", bar: "bg-[var(--lane-4-bar)]", text: "text-[var(--lane-4-text)]", count: "bg-[var(--lane-4-bar)]" },
  { box: "bg-[var(--lane-5-bg)] ring-[var(--lane-5-ring)]", bar: "bg-[var(--lane-5-bar)]", text: "text-[var(--lane-5-text)]", count: "bg-[var(--lane-5-bar)]" },
  { box: "bg-[var(--lane-6-bg)] ring-[var(--lane-6-ring)]", bar: "bg-[var(--lane-6-bar)]", text: "text-[var(--lane-6-text)]", count: "bg-[var(--lane-6-bar)]" },
];

// All the columns share the board's width while each has room to read (190px).
// Past that they scroll, with four fitted and a sliver of the next one showing.
// cqw is the board's width, less its padding.
const FIT_LANES = 4;
export const fitWidth = (count: number) => {
  const n = Math.max(count, FIT_LANES);
  const all = `(100cqw - ${n - 1}rem) / ${n}`;
  const four = `(100cqw - ${FIT_LANES - 1}rem${n > FIT_LANES ? " - 2.5rem" : ""}) / ${FIT_LANES}`;
  return { "--w": `max(180px, ${all}, min(190px, ${four}))` } as React.CSSProperties;
};

// Columns worked out from the cards have more under each card (why it's there,
// buttons), so they keep a wider minimum and scroll sooner. A width the user
// dragged for the lists can't make them narrower than that either.
const CUT_MIN = 270;
export const cutWidth = (count: number, chosen: number) =>
  ({ "--w": chosen ? `${Math.max(chosen, CUT_MIN)}px` : `max(${CUT_MIN}px, (100cqw - ${count - 1}rem) / ${Math.max(count, 3)})` }) as React.CSSProperties;

export const T = "t:"; // draggable card ids: "t:<card>", or "t:<card>@@<column>" where it can be in several
export const fromId = (id: string) => id.slice(T.length).split("@@")[0];
export const COL = "col:"; // droppable columns that aren't lists: COL_DONE, or "col:label:<id>"
export const COL_LABEL = `${COL}label:`;
export const COL_DONE = `${COL}done`;
export const COL_DONE_BAR = `${COL}done-bar`; // the same, beside Cancel: the Done column can be off to the side
